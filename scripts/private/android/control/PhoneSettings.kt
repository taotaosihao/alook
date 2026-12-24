package ai.alook.android

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.Toast

internal object PhoneSettings {
    fun open(activity: Activity, tool: PhoneTool) {
        when (tool) {
            PhoneTool.SETTINGS -> PersonalSettings.open(activity, PersonalSettings.Page.SETTINGS)
            PhoneTool.CONTROL -> PersonalSettings.open(activity, PersonalSettings.Page.CONTROL)
            PhoneTool.PREVIEW -> PersonalSettings.open(activity, PersonalSettings.Page.PREVIEW)
            PhoneTool.FILES -> activity.startActivity(Intent(activity, PhoneInbox::class.java))
            PhoneTool.TERMINAL -> activity.startActivity(Intent(activity, LinuxManager::class.java))
            PhoneTool.DESKTOP -> activity.startActivity(Intent(activity, LinuxManager::class.java).putExtra(LinuxManager.DESKTOP, true))
            PhoneTool.RULES -> activity.startActivity(Intent(activity, PhoneRulesActivity::class.java))
            PhoneTool.PAGES -> activity.startActivity(Intent(activity, ArtifactPins::class.java))
            PhoneTool.PERMISSIONS -> PersonalSettings.open(activity, PersonalSettings.Page.PERMISSIONS)
            PhoneTool.QUICK -> PersonalSettings.open(activity, PersonalSettings.Page.QUICK)
            PhoneTool.DIAGNOSTICS -> activity.startActivity(Intent(activity, PhoneDoctorPage::class.java))
            PhoneTool.UPDATES -> PersonalSettings.open(activity, PersonalSettings.Page.UPDATES)
        }
    }

    fun addPermissions(activity: Activity, column: LinearLayout) {
        val palette = activity.alookPalette()
        val accessibilityOn = LocalControl.connected != null
        val notifyOn = PhoneControlService.canNotify(activity)
        val listenerOn = Settings.Secure.getString(activity.contentResolver, "enabled_notification_listeners")
            .orEmpty().contains(activity.packageName)
        val shizukuReady = ShizukuDisplay.unavailableReason() == null

        column.addView(AlookUi.sectionHeader(activity, palette, activity.tr("核心权限", "Core Permissions"), topMarginDp = 0))
        val coreGroup = AlookUi.groupCard(activity, palette)
        AlookUi.addGroupRow(
            coreGroup,
            palette,
            AlookUi.actionRow(
                activity,
                palette,
                title = activity.tr("系统无障碍服务", "Accessibility Service"),
                subtitle = activity.tr("用于读取界面节点与执行点击、输入和滑动", "Read screen nodes and perform taps, typing, and swipes"),
                badgeText = if (accessibilityOn) activity.tr("已连接", "Connected") else activity.tr("未启用", "Off"),
                badgeTone = if (accessibilityOn) AlookTone.SUCCESS else AlookTone.WARNING,
            ) {
                activity.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            },
        )
        AlookUi.addGroupRow(
            coreGroup,
            palette,
            AlookUi.actionRow(
                activity,
                palette,
                title = activity.tr("应用通知权限", "App Notifications"),
                subtitle = activity.tr("提供常驻急停按钮与敏感操作确认提醒", "Show emergency stop controls and approval alerts"),
                badgeText = if (notifyOn) activity.tr("已允许", "Allowed") else activity.tr("未允许", "Denied"),
                badgeTone = if (notifyOn) AlookTone.SUCCESS else AlookTone.WARNING,
            ) {
                val intent = if (Build.VERSION.SDK_INT >= 26) {
                    Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
                } else {
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null))
                }
                activity.startActivity(intent)
            },
        )
        AlookUi.addGroupRow(
            coreGroup,
            palette,
            AlookUi.actionRow(
                activity,
                palette,
                title = activity.tr("通知访问权限", "Notification Listener"),
                subtitle = activity.tr("允许助手读取、回复或消除系统通知", "Allow bots to read, reply to, or dismiss notifications"),
                badgeText = if (listenerOn) activity.tr("已允许", "Allowed") else activity.tr("未允许", "Off"),
                badgeTone = if (listenerOn) AlookTone.SUCCESS else AlookTone.NEUTRAL,
            ) {
                activity.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
            },
        )
        AlookUi.addGroupRow(
            coreGroup,
            palette,
            AlookUi.actionRow(
                activity,
                palette,
                title = activity.tr("授权文件夹", "Authorized Folder"),
                subtitle = activity.tr("通过系统 SAF 管理允许读写的目录", "Manage read/write directories via system SAF"),
            ) {
                activity.startActivity(Intent(activity, StorageFolderPage::class.java))
            },
        )
        column.addView(coreGroup)

        column.addView(AlookUi.sectionHeader(activity, palette, activity.tr("虚拟屏与 Shizuku", "Virtual Display & Shizuku")))
        val virtualGroup = AlookUi.groupCard(activity, palette)
        AlookUi.addGroupRow(
            virtualGroup,
            palette,
            AlookUi.actionRow(
                activity,
                palette,
                title = activity.tr("申请 Shizuku 权限", "Request Shizuku Permission"),
                subtitle = activity.tr("在独立虚拟屏运行自动化任务，避免打断主屏", "Run automation on an isolated virtual display"),
                badgeText = if (shizukuReady) activity.tr("已连接", "Ready") else activity.tr("未就绪", "Not Ready"),
                badgeTone = if (shizukuReady) AlookTone.SUCCESS else AlookTone.NEUTRAL,
            ) {
                runCatching { ShizukuDisplay.requestPermission(2) }.onFailure {
                    Toast.makeText(activity, activity.tr("先启动 Shizuku，再申请权限", "Start Shizuku first, then request permission"), Toast.LENGTH_LONG).show()
                }
            },
        )
        val prefs = activity.getSharedPreferences("phone_display", Activity.MODE_PRIVATE)
        var virtual = prefs.getBoolean("virtual", false)
        var virtualPill: LinearLayout? = null
        val virtualRow = AlookUi.actionRow(
            activity,
            palette,
            title = activity.tr("Shizuku 虚拟屏模式", "Shizuku Virtual Display"),
            subtitle = activity.tr("切换后于下次开启远程控制时生效", "Takes effect next time remote control starts"),
            badgeText = if (virtual) activity.tr("已启用", "Enabled") else activity.tr("已关闭", "Off"),
            badgeTone = if (virtual) AlookTone.ACTIVE else AlookTone.NEUTRAL,
            showChevron = false,
        ) {
            LocalControl.connected?.stopRemoteControl()
            virtual = !virtual
            prefs.edit().putBoolean("virtual", virtual).apply()
            virtualPill?.let {
                AlookUi.updatePill(
                    it,
                    palette,
                    if (virtual) activity.tr("已启用", "Enabled") else activity.tr("已关闭", "Off"),
                    if (virtual) AlookTone.ACTIVE else AlookTone.NEUTRAL,
                )
            }
        }
        virtualPill = virtualRow.getChildAt(virtualRow.childCount - 1) as? LinearLayout
        AlookUi.addGroupRow(virtualGroup, palette, virtualRow)
        column.addView(virtualGroup)
    }

    fun addQuick(activity: Activity, column: LinearLayout) {
        val palette = activity.alookPalette()
        column.addView(AlookUi.sectionHeader(activity, palette, activity.tr("悬浮侧边条", "Edge Floating Handle"), topMarginDp = 0))

        val ballCard = AlookUi.groupCard(activity, palette)
        var enabled = PhoneControlHost.screenBallEnabled(activity)
        var ballPill: LinearLayout? = null
        val toggleRow = AlookUi.actionRow(
            activity,
            palette,
            title = activity.tr("显示侧边快聊浮窗", "Show Floating Quick Chat"),
            subtitle = activity.tr("贴边停靠，支持跨应用快速抓屏与查看任务状态", "Docked to screen edge for quick capture and status"),
            badgeText = if (enabled) activity.tr("已开启", "On") else activity.tr("已关闭", "Off"),
            badgeTone = if (enabled) AlookTone.SUCCESS else AlookTone.NEUTRAL,
            showChevron = false,
        ) {
            enabled = !enabled
            PhoneControlHost.setScreenBall(activity, enabled)
            ballPill?.let {
                AlookUi.updatePill(
                    it,
                    palette,
                    if (enabled) activity.tr("已开启", "On") else activity.tr("已关闭", "Off"),
                    if (enabled) AlookTone.SUCCESS else AlookTone.NEUTRAL,
                )
            }
        }
        ballPill = toggleRow.getChildAt(toggleRow.childCount - 1) as? LinearLayout
        AlookUi.addGroupRow(ballCard, palette, toggleRow)

        val guideBox = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(activity.dp(16), activity.dp(12), activity.dp(16), activity.dp(14))
            addView(
                AlookUi.bodyText(
                    activity,
                    palette,
                    activity.tr(
                        "手势说明：单击抓取当前屏幕文字 · 双击附带窗口截图 · 长按开启语音输入 · 上下拖动调高度，跨中线换边。",
                        "Gestures: Tap to capture screen text · Double-tap to include screenshot · Long-press for voice · Drag vertically or across edges to reposition.",
                    ),
                ),
            )
        }
        AlookUi.addGroupRow(ballCard, palette, guideBox)
        column.addView(ballCard)

        column.addView(AlookUi.sectionHeader(activity, palette, activity.tr("快聊与默认助手", "Quick Chat & Default Bot")))
        val defaultName = activity.getSharedPreferences("screen_bot", Activity.MODE_PRIVATE).getString("name", null)
        val chatGroup = AlookUi.groupCard(activity, palette)
        AlookUi.addGroupRow(
            chatGroup,
            palette,
            AlookUi.actionRow(
                activity,
                palette,
                title = activity.tr("快聊与默认助手", "Quick Chat & Default Bot"),
                subtitle = activity.tr("管理默认发送目标，或立即打开快聊窗口", "Manage default target or open Quick Chat now"),
                badgeText = defaultName ?: activity.tr("未设默认", "Not Set"),
                badgeTone = if (defaultName != null) AlookTone.ACTIVE else AlookTone.NEUTRAL,
            ) {
                activity.startActivity(Intent(activity, ScreenChatActivity::class.java))
            },
        )
        column.addView(chatGroup)

        val space = android.view.View(activity)
        column.addView(space, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, activity.dp(4)))
    }
}
