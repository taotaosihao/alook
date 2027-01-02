package ai.alook.android

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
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
            PhoneTool.RUNTIME -> activity.startActivity(Intent(activity, RuntimeSettings::class.java))
            PhoneTool.RULES -> activity.startActivity(Intent(activity, PhoneRulesActivity::class.java))
            PhoneTool.CALL -> activity.startActivity(OutboundCallPage.intent(activity))
            PhoneTool.PAGES -> activity.startActivity(Intent(activity, ArtifactPins::class.java))
            PhoneTool.PERMISSIONS -> PersonalSettings.open(activity, PersonalSettings.Page.PERMISSIONS)
            PhoneTool.QUICK -> PersonalSettings.open(activity, PersonalSettings.Page.QUICK)
            PhoneTool.DIAGNOSTICS -> activity.startActivity(Intent(activity, PhoneDoctorPage::class.java))
            PhoneTool.UPDATES -> PersonalSettings.open(activity, PersonalSettings.Page.UPDATES)
        }
    }

    private fun openBatteryOptimizationSettings(activity: Activity, ignoringBattery: Boolean) {
        val packageUri = Uri.parse("package:${activity.packageName}")
        val target = if (!ignoringBattery) {
            Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, packageUri)
        } else {
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri)
        }
        val opened = runCatching { activity.startActivity(target) }.isSuccess
        if (!opened) {
            runCatching { activity.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
                .onFailure {
                    runCatching { activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri)) }
                }
        }
    }

    fun addPermissions(activity: Activity, column: LinearLayout) {
        val palette = activity.alookPalette()
        val accessibilityOn = LocalControl.connected != null
        val notifyOn = PhoneControlService.canNotify(activity)
        val listenerOn = Settings.Secure.getString(activity.contentResolver, "enabled_notification_listeners")
            .orEmpty().contains(activity.packageName)
        val ignoringBattery = activity.getSystemService(PowerManager::class.java)
            ?.isIgnoringBatteryOptimizations(activity.packageName) == true
        val shizukuReady = ShizukuDisplay.unavailableReason() == null

        column.addView(AlookUi.sectionHeader(activity, palette, activity.tr("核心权限与后台保活", "Core Permissions & Keep Alive"), topMarginDp = 0))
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
                title = activity.tr("后台电池优化白名单", "Battery Optimization Exemption"),
                subtitle = activity.tr(
                    if (ignoringBattery) "已加入白名单，点此查看应用信息（建议省电策略设「无限制」、自启动「允许」并锁后台卡片）"
                    else "避免息屏或切后台时被系统冻结断连，点此申请白名单",
                    if (ignoringBattery) "Ignored. Tap to open App Info (set Battery Saver to No Restrictions and allow Autostart)"
                    else "Prevent background freezing and disconnects on screen off",
                ),
                badgeText = if (ignoringBattery) activity.tr("已开启", "On") else activity.tr("未开启", "Off"),
                badgeTone = if (ignoringBattery) AlookTone.SUCCESS else AlookTone.WARNING,
            ) {
                openBatteryOptimizationSettings(activity, ignoringBattery)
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
        AlookUi.addGroupRow(virtualGroup, palette, AlookUi.toggleRow(
            activity,
            palette,
            title = activity.tr("在虚拟屏执行", "Use the virtual display"),
            subtitle = activity.tr("助手在独立屏幕操作，不占用主屏。手机控制开启时可直接切换", "Bots work on a separate screen. You can switch while phone control is on"),
            checked = PhoneControlHost.virtualDisplay(activity),
        ) { checked, switch ->
            PhoneControlHost.setVirtualDisplay(activity, checked) {
                val saved = PhoneControlHost.virtualDisplay(activity)
                if (saved != checked) {
                    // The user cancelled, so the row goes back to the saved choice.
                    column.removeAllViews()
                    addPermissions(activity, column)
                } else AlookUi.updateToggleSwitch(switch, palette, saved)
            }
        })
        column.addView(virtualGroup)
    }

    fun addQuick(activity: Activity, column: LinearLayout) {
        val palette = activity.alookPalette()
        column.addView(AlookUi.sectionHeader(activity, palette, activity.tr("侧边条", "Edge handle"), topMarginDp = 0))

        val ballCard = AlookUi.groupCard(activity, palette)
        var enabled = PhoneControlHost.screenBallEnabled(activity)
        var ballPill: LinearLayout? = null
        val toggleRow = AlookUi.actionRow(
            activity,
            palette,
            title = activity.tr("显示侧边条", "Show the edge handle"),
            subtitle = activity.tr("贴在屏幕边缘，在任何应用中打开快聊", "Sits at the screen edge and opens Quick chat over any app"),
            badgeText = if (enabled) activity.tr("已开启", "On") else activity.tr("已关闭", "Off"),
            badgeTone = if (enabled) AlookTone.SUCCESS else AlookTone.NEUTRAL,
            showChevron = false,
        ) {
            enabled = !enabled
            PhoneControlHost.setScreenBall(activity, enabled)
            if (enabled && LocalControl.connected == null) {
                Toast.makeText(activity, activity.tr("请先在手机权限中开启无障碍，侧边条才会显示", "Turn on accessibility in Phone permissions to see the handle"), Toast.LENGTH_LONG).show()
            }
            PhoneControlHost.explainScreenBall(activity)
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
            addView(AlookUi.bodyText(activity, palette, activity.getString(R.string.pc_ball_help)))
        }
        AlookUi.addGroupRow(ballCard, palette, guideBox)
        column.addView(ballCard)

        column.addView(AlookUi.sectionHeader(activity, palette, activity.tr("快聊", "Quick chat")))
        val defaultName = activity.getSharedPreferences("screen_bot", Activity.MODE_PRIVATE).getString("name", null)
        val chatGroup = AlookUi.groupCard(activity, palette)
        AlookUi.addGroupRow(
            chatGroup,
            palette,
            AlookUi.actionRow(
                activity,
                palette,
                title = activity.tr("打开快聊", "Open Quick chat"),
                subtitle = activity.tr("在快聊中切换助手并设为默认", "Switch bots there and set the default"),
                badgeText = defaultName ?: activity.tr("未设默认", "Not Set"),
                badgeTone = if (defaultName != null) AlookTone.ACTIVE else AlookTone.NEUTRAL,
            ) {
                ScreenChats.forContext(activity).openScreenChat(null)
            },
        )
        column.addView(chatGroup)

        val space = android.view.View(activity)
        column.addView(space, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, activity.dp(4)))
    }
}
