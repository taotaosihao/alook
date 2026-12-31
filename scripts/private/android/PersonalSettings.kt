package ai.alook.android

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

class PersonalSettings : Activity() {
    internal enum class Page(
        val titleZh: String,
        val titleEn: String,
        val subtitleZh: String? = null,
        val subtitleEn: String? = null,
    ) {
        DEVICES("这台手机", "This phone", "Android Machine 配对与设备能力", "Android Machine pairing & capabilities"),
        WORKBENCH("手机工具", "Phone tools", "待办、文件、规则与手机 Linux", "To-dos, files, rules & Linux"),
        SETTINGS("手机设置", "Phone settings", "仅作用于当前这台 Android 设备", "Applies to this Android device only"),
        ACCOUNT("账号设置", "Account Settings", "私服身份、默认助手、语言与提醒", "Identity, default bot, language & alerts"),
        CONTROL("手机控制", "Phone control", "允许已授权的 Bot 通过设备通道控制本机", "Allow authorized bots to control this device"),
        PREVIEW("手机画面", "Phone screen", "查看 Bot 在虚拟屏上的操作，随时接管", "Watch what bots do on the virtual display and take over"),
        PERMISSIONS("手机权限", "Phone Permissions", "无障碍、通知、目录与 Shizuku", "Accessibility, notifications, folders & Shizuku"),
        QUICK("快聊", "Quick chat", "侧边条、手势与默认助手", "Edge handle, gestures & default bot"),
        UPDATES("检查更新", "Check for Updates", "私服版本校验与更新", "Verify and install private server updates"),
    }

    companion object {
        private const val PAGE = "alook-phone-settings-page"

        internal fun intent(context: Context, page: Page): Intent =
            Intent(context, PersonalSettings::class.java).putExtra(PAGE, page.name)

        internal fun open(activity: Activity, page: Page) = activity.startActivity(intent(activity, page))
    }

    private lateinit var palette: AlookPalette
    private lateinit var page: Page
    private var routeArg: String? = null
    private lateinit var column: LinearLayout
    private var alertsToggle: FrameLayout? = null
    private var paused = false

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AlookLocale.wrap(newBase))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        routeArg = intent.getStringExtra(PAGE)
        page = Page.entries.firstOrNull { it.name == routeArg } ?: Page.SETTINGS
        buildPage()
    }

    override fun onPause() {
        paused = true
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        if (paused && page in setOf(Page.SETTINGS, Page.ACCOUNT, Page.PERMISSIONS, Page.QUICK, Page.CONTROL, Page.DEVICES, Page.PREVIEW)) {
            paused = false
            buildPage()
        } else {
            paused = false
        }
    }

    private fun buildPage() {
        palette = alookPalette()
        alertsToggle = null
        val pageTitle = tr(page.titleZh, page.titleEn)
        val subZh = page.subtitleZh
        val subEn = page.subtitleEn
        val pageSubtitle = if (subZh != null && subEn != null) tr(subZh, subEn) else null
        column = AlookUi.page(this, pageTitle, pageSubtitle) { finish() }
        when (page) {
            Page.DEVICES -> devices()
            Page.WORKBENCH -> workbench()
            Page.SETTINGS -> settings(routeArg == null)
            Page.ACCOUNT -> account()
            Page.CONTROL -> control()
            Page.PREVIEW -> preview()
            Page.PERMISSIONS -> PhoneSettings.addPermissions(this, column)
            Page.QUICK -> PhoneSettings.addQuick(this, column)
            Page.UPDATES -> updates()
        }
    }

    private fun openCommunity(target: PhoneToolWebPage) {
        startActivity(Intent(this, MainActivity::class.java).putExtra(PHONE_TOOL_WEB_PAGE, target.name))
        finish()
    }

    private fun devices() {
        AndroidMachine.resume(this)
        val hero = AlookUi.card(this, palette)
        val topRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            }
        }
        val modelTitle = TextView(this).apply {
            text = "Android · ${Build.MODEL}"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val statusPill = AlookUi.pill(this, palette, AndroidMachine.status, AlookTone.NEUTRAL)
        topRow.addView(modelTitle)
        topRow.addView(statusPill)
        hero.addView(topRow)

        val metaText = TextView(this).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            typeface = AlookUi.monoTypeface
            setTextColor(palette.mutedForeground)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(14)
            }
        }
        hero.addView(metaText)

        val connectBtn = AlookUi.button(this, palette, tr("连接 Android Machine", "Connect Android Machine"), style = "primary") {
            AndroidMachine.resume(this, true)
        }
        hero.addView(connectBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        column.addView(hero)

        fun refresh() {
            if (isFinishing || isDestroyed || !hero.isAttachedToWindow) return
            val online = AndroidMachine.online()
            AlookUi.updatePill(
                statusPill,
                palette,
                if (online) tr("在线", "Online") else AndroidMachine.status,
                if (online) AlookTone.SUCCESS else AlookTone.NEUTRAL,
            )
            val tail = AndroidMachine.machineId.takeLast(6).ifBlank { tr("未配对", "Unpaired") }
            metaText.text = "MACHINE #$tail"
            connectBtn.text = if (online) tr("本机已在线", "Device Online") else tr("连接 Android Machine", "Connect Android Machine")
            AlookUi.styleButton(connectBtn, palette, "primary", enabled = !online)
            hero.postDelayed(::refresh, 1000)
        }
        hero.post(::refresh)

        column.addView(AlookUi.sectionHeader(this, palette, tr("设备能力", "Device Capabilities")))
        val group = AlookUi.groupCard(this, palette)
        AlookUi.addGroupRow(group, palette, AlookUi.actionRow(this, palette, tr("设备列表", "Paired Devices"), tr("查看当前账号已配对的所有设备", "View all devices paired to your account")) {
            openCommunity(PhoneToolWebPage.DEVICES)
        })
        AlookUi.addGroupRow(group, palette, AlookUi.actionRow(this, palette, tr("手机控制", "Phone control"), tr("开启远程手机控制或执行本机调试操作", "Enable remote phone control or run local debug actions")) {
            PhoneSettings.open(this, PhoneTool.CONTROL)
        })
        AlookUi.addGroupRow(group, palette, AlookUi.actionRow(this, palette, tr("手机画面", "Phone screen"), tr("将虚拟屏画面按需共享到本人桌面", "Share virtual display to your desktop on demand")) {
            PhoneSettings.open(this, PhoneTool.PREVIEW)
        })
        AlookUi.addGroupRow(group, palette, AlookUi.actionRow(this, palette, tr("文件传输", "File transfer"), tr("在手机与桌面收件箱之间传输文件", "Transfer files between phone and desktop inbox")) {
            PhoneSettings.open(this, PhoneTool.FILES)
        })
        column.addView(group)
    }

    private fun workbench() {
        column.addView(AlookUi.sectionHeader(this, palette, tr("效率与自动化", "Productivity & Automation"), topMarginDp = 0))
        val group = AlookUi.groupCard(this, palette)
        AlookUi.addGroupRow(group, palette, AlookUi.actionRow(this, palette, tr("待办", "To-dos"), tr("记录待办并设置提醒", "Keep to-dos and set reminders")) {
            openCommunity(PhoneToolWebPage.TASKS)
        })
        AlookUi.addGroupRow(group, palette, AlookUi.actionRow(this, palette, tr("笔记", "Notes"), tr("助手整理好的笔记与收藏", "Notes and saved items organized by your bot")) {
            openCommunity(PhoneToolWebPage.NOTES)
        })
        AlookUi.addGroupRow(group, palette, AlookUi.actionRow(this, palette, tr("日程", "Schedule"), tr("查看助手的定时任务", "See scheduled bot tasks")) {
            openCommunity(PhoneToolWebPage.SCHEDULE)
        })
        AlookUi.addGroupRow(group, palette, AlookUi.actionRow(this, palette, tr("文件传输", "File transfer"), tr("在手机与电脑之间传输文件", "Move files between this phone and your computers")) {
            PhoneSettings.open(this, PhoneTool.FILES)
        })
        AlookUi.addGroupRow(group, palette, AlookUi.actionRow(this, palette, tr("收藏页面", "Pinned pages"), tr("与网页端同步的 HTTPS 页面", "HTTPS pages, synced with the web app")) {
            PhoneSettings.open(this, PhoneTool.PAGES)
        })
        AlookUi.addGroupRow(group, palette, AlookUi.actionRow(this, palette, tr("手机规则", "Phone rules"), tr("基于通知、电量、网络与围栏的本地触发器", "Local triggers for notifications, battery, Wi-Fi & geofences")) {
            PhoneSettings.open(this, PhoneTool.RULES)
        })
        AlookUi.addGroupRow(group, palette, AlookUi.actionRow(this, palette, tr("通话助手", "Call assistant"), tr("通话时让 AI 旁听提醒你，或替你和对方说", "An AI listens in and gives you hints, or does the talking")) {
            PhoneSettings.open(this, PhoneTool.CALL)
        })
        column.addView(group)

        column.addView(AlookUi.sectionHeader(this, palette, tr("手机 Linux", "Linux on this phone")))
        val linuxGroup = AlookUi.groupCard(this, palette)
        AlookUi.addGroupRow(linuxGroup, palette, AlookUi.actionRow(this, palette, tr("终端", "Terminal"), tr("管理 Ubuntu 私有环境与命令行", "Manage private Ubuntu environment and CLI")) {
            PhoneSettings.open(this, PhoneTool.TERMINAL)
        })
        AlookUi.addGroupRow(linuxGroup, palette, AlookUi.actionRow(this, palette, tr("图形窗口", "Desktop window"), tr("启动内置 VNC 图形桌面窗口", "Launch built-in VNC graphical desktop")) {
            PhoneSettings.open(this, PhoneTool.DESKTOP)
        })
        column.addView(linuxGroup)
    }

    private fun settings(fromLauncher: Boolean) {
        column.addView(
            AlookUi.segmentedTabs(this, palette, tr("手机设置", "Phone"), tr("账号设置", "Account"), selectedRight = false) { toAccount ->
                if (toAccount) {
                    page = Page.ACCOUNT
                    buildPage()
                }
            },
        )

        if (fromLauncher) {
            val quickGroup = AlookUi.groupCard(this, palette)
            AlookUi.addGroupRow(quickGroup, palette, AlookUi.actionRow(this, palette, tr("打开 Alook", "Open Alook"), tr("返回主社区与聊天界面", "Return to main community and chat")) {
                startActivity(Intent(this, MainActivity::class.java))
                finish()
            })
            AlookUi.addGroupRow(quickGroup, palette, AlookUi.actionRow(this, palette, tr("手机工具", "Phone tools"), tr("待办、文件、规则与手机 Linux", "To-dos, files, rules & Linux")) {
                open(this, Page.WORKBENCH)
            })
            column.addView(quickGroup)
        }

        AndroidMachine.resume(this)
        val deviceHero = AlookUi.card(this, palette, paddingDp = 14)
        val heroHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(4)
            }
        }
        val deviceTitle = TextView(this).apply {
            text = "Android · ${Build.MODEL}"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val devicePill = AlookUi.pill(this, palette, AndroidMachine.status, AlookTone.NEUTRAL)
        heroHeader.addView(deviceTitle)
        heroHeader.addView(devicePill)
        deviceHero.addView(heroHeader)

        val deviceMeta = TextView(this).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = AlookUi.monoTypeface
            setTextColor(palette.mutedForeground)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(10)
            }
        }
        deviceHero.addView(deviceMeta)

        val heroActions = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
        }
        val reconnectBtn = AlookUi.button(this, palette, tr("连接本机", "Connect Device"), style = "primary") {
            AndroidMachine.resume(this, true)
        }.apply {
            minimumHeight = dp(40)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
            setPadding(dp(12), dp(8), dp(12), dp(8))
        }
        val detailBtn = AlookUi.button(this, palette, tr("设备详情", "Device details"), style = "secondary") {
            open(this, Page.DEVICES)
        }.apply {
            minimumHeight = dp(40)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
            setPadding(dp(12), dp(8), dp(12), dp(8))
        }
        heroActions.addView(reconnectBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginEnd = dp(8)
        })
        heroActions.addView(detailBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        deviceHero.addView(heroActions)
        column.addView(deviceHero)

        fun refreshDeviceHero() {
            if (isFinishing || isDestroyed || !deviceHero.isAttachedToWindow) return
            val online = AndroidMachine.online()
            val tail = AndroidMachine.machineId.takeLast(6).ifBlank { tr("未配对", "Unpaired") }
            deviceMeta.text = "MACHINE #$tail · Android ${Build.VERSION.RELEASE}"
            AlookUi.updatePill(
                devicePill,
                palette,
                if (online) tr("在线", "Online") else AndroidMachine.status,
                if (online) AlookTone.SUCCESS else AlookTone.NEUTRAL,
            )
            reconnectBtn.text = if (online) tr("本机已在线", "Online") else tr("连接本机", "Connect Device")
            AlookUi.styleButton(reconnectBtn, palette, "primary", enabled = !online)
            deviceHero.postDelayed(::refreshDeviceHero, 1000)
        }
        deviceHero.post(::refreshDeviceHero)

        column.addView(AlookUi.sectionHeader(this, palette, tr("浮窗与控制", "Floating & Control"), topMarginDp = 4))
        val controlGroup = AlookUi.groupCard(this, palette)
        val permsReady = LocalControl.connected != null && PhoneControlService.canNotify(this)
        AlookUi.addGroupRow(
            controlGroup,
            palette,
            AlookUi.actionRow(
                this,
                palette,
                title = tr("手机权限", "Phone permissions"),
                subtitle = tr("无障碍、应用通知、通知访问、目录与 Shizuku", "Accessibility, notifications, folders & Shizuku"),
                badgeText = if (permsReady) tr("已就绪", "Ready") else tr("待配置", "Setup"),
                badgeTone = if (permsReady) AlookTone.SUCCESS else AlookTone.WARNING,
            ) {
                PhoneSettings.open(this, PhoneTool.PERMISSIONS)
            },
        )
        val remoteEnabled = LocalControl.connected?.remoteControlEnabled == true
        AlookUi.addGroupRow(
            controlGroup,
            palette,
            AlookUi.actionRow(
                this,
                palette,
                title = tr("手机控制", "Phone control"),
                subtitle = tr("远程手机控制开关与本机调试操作", "Remote phone control switch & local debug actions"),
                badgeText = if (remoteEnabled) tr("已开启", "Enabled") else null,
                badgeTone = AlookTone.SUCCESS,
            ) {
                PhoneSettings.open(this, PhoneTool.CONTROL)
            },
        )
        AlookUi.addGroupRow(
            controlGroup,
            palette,
            AlookUi.actionRow(
                this,
                palette,
                title = tr("快聊", "Quick chat"),
                subtitle = tr("侧边条开关、手势说明与默认助手", "Edge handle, gestures & default bot"),
                badgeText = if (PhoneControlHost.screenBallEnabled(this)) tr("已开启", "On") else tr("已关闭", "Off"),
                badgeTone = if (PhoneControlHost.screenBallEnabled(this)) AlookTone.SUCCESS else AlookTone.NEUTRAL,
            ) {
                PhoneSettings.open(this, PhoneTool.QUICK)
            },
        )
        column.addView(controlGroup)

        column.addView(AlookUi.sectionHeader(this, palette, tr("本机运行环境", "Local Runtime")))
        val envGroup = AlookUi.groupCard(this, palette)
        if (File(applicationInfo.nativeLibraryDir, "libtawcroot.so").canExecute()) {
            AlookUi.addGroupRow(envGroup, palette, AlookUi.actionRow(this, palette, tr("本机 Codex 与环境", "Local Codex & Runtime"), tr("Linux、Alook Daemon 和 Agent 命令行", "Linux, Alook Daemon & Agent CLI")) {
                startActivity(Intent(this, RuntimeSettings::class.java))
            })
        }
        AlookUi.addGroupRow(envGroup, palette, AlookUi.actionRow(this, palette, tr("本机诊断", "Device Diagnostics"), tr("检查各项权限、连接与虚拟屏状态", "Inspect permissions, connection & virtual display")) {
            PhoneSettings.open(this, PhoneTool.DIAGNOSTICS)
        })
        AlookUi.addGroupRow(envGroup, palette, AlookUi.actionRow(this, palette, tr("检查应用更新", "Check for Updates"), "Alook ${BuildConfig.VERSION_NAME}") {
            PhoneSettings.open(this, PhoneTool.UPDATES)
        })
        column.addView(envGroup)
    }

    private fun account() {
        column.addView(
            AlookUi.segmentedTabs(this, palette, tr("手机设置", "Phone"), tr("账号设置", "Account"), selectedRight = true) { toAccount ->
                if (!toAccount) {
                    page = Page.SETTINGS
                    buildPage()
                }
            },
        )

        val profileHero = AlookUi.card(this, palette, paddingDp = 16)
        val profileHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(6)
            }
        }
        val profileName = TextView(this).apply {
            text = tr("正在读取账号…", "Loading account…")
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val profilePill = AlookUi.pill(this, palette, tr("检查中", "Checking"), AlookTone.NEUTRAL)
        profileHeader.addView(profileName)
        profileHeader.addView(profilePill)
        profileHero.addView(profileHeader)

        val host = PHONE_TOOLS_ORIGIN.removePrefix("https://")
        val profileMeta = TextView(this).apply {
            text = host
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            typeface = AlookUi.monoTypeface
            setTextColor(palette.mutedForeground)
        }
        profileHero.addView(profileMeta)
        column.addView(profileHero)

        Thread {
            runCatching { PersonalApi().request("account").getJSONObject("user") }.onSuccess { user ->
                val name = user.optString("displayName")
                    .ifBlank { user.optString("name") }
                    .ifBlank { user.optString("username") }
                    .ifBlank { tr("当前私服账号", "Private Server Account") }
                val handle = user.optString("email").ifBlank { user.optString("id").takeLast(8) }
                runOnUiThread {
                    if (isFinishing || isDestroyed || !profileHero.isAttachedToWindow) return@runOnUiThread
                    profileName.text = name
                    profileMeta.text = if (handle.isNotBlank()) "$host · $handle" else host
                    AlookUi.updatePill(profilePill, palette, tr("已登录", "Signed In"), AlookTone.SUCCESS)
                }
            }.onFailure {
                runOnUiThread {
                    if (isFinishing || isDestroyed || !profileHero.isAttachedToWindow) return@runOnUiThread
                    profileName.text = tr("私服账号", "Private Account")
                    AlookUi.updatePill(profilePill, palette, tr("未连接", "Offline"), AlookTone.WARNING)
                }
            }
        }.start()

        column.addView(AlookUi.sectionHeader(this, palette, tr("默认助手与偏好", "Default Bot & Preferences"), topMarginDp = 4))
        val botGroup = AlookUi.groupCard(this, palette)
        val savedBotName = getSharedPreferences("screen_bot", MODE_PRIVATE).getString("name", null)
        var botPill: LinearLayout? = null
        val defaultBotRow = AlookUi.actionRow(
            this,
            palette,
            title = tr("快聊与分享的默认助手", "Default bot for Quick chat and sharing"),
            subtitle = tr("用于侧边浮窗快聊与系统分享面板", "Used for floating Quick chat and system share sheet"),
            badgeText = savedBotName ?: tr("未设置", "Not Set"),
            badgeTone = if (savedBotName != null) AlookTone.ACTIVE else AlookTone.NEUTRAL,
        ) {
            Thread {
                runCatching { ScreenChats.ownBots(PersonalApi()) }.onSuccess { bots ->
                    runOnUiThread {
                        if (isFinishing || isDestroyed) return@runOnUiThread
                        val currentId = ScreenBotPreference.id(this)
                        val items = bots.map { obj ->
                            AlookBotItem(
                                id = obj.getString("id"),
                                name = obj.getString("name"),
                                subtitle = obj.optString("description").ifBlank { tr("本人私聊助手", "Personal DM bot") },
                                online = true,
                            )
                        }
                        AlookUi.showBotPicker(
                            activity = this,
                            title = tr("选择默认助手", "Select Default Bot"),
                            bots = items,
                            selectedId = currentId,
                            defaultId = currentId,
                            showDefaultToggle = false,
                            initialRememberDefault = true,
                        ) { picked, _ ->
                            val raw = bots.firstOrNull { it.getString("id") == picked.id }
                            if (raw != null) {
                                ScreenBotPreference.save(this, raw)
                                botPill?.let { AlookUi.updatePill(it, palette, picked.name, AlookTone.ACTIVE) }
                                Toast.makeText(this, tr("已设为默认助手：${picked.name}", "Default bot set to ${picked.name}"), Toast.LENGTH_SHORT).show()
                            }
                        }
                    }
                }.onFailure {
                    runOnUiThread {
                        if (!isFinishing && !isDestroyed) Toast.makeText(this, tr("无法读取助手列表，请检查登录和网络", "Failed to load bots. Check sign-in and network."), Toast.LENGTH_LONG).show()
                    }
                }
            }.start()
        }
        botPill = defaultBotRow.getChildAt(defaultBotRow.childCount - 2) as? LinearLayout
        AlookUi.addGroupRow(botGroup, palette, defaultBotRow)
        AlookUi.addGroupRow(
            botGroup,
            palette,
            AlookUi.actionRow(
                this,
                palette,
                title = tr("界面语言", "Language"),
                subtitle = tr("默认跟随系统，也可手动切换中英文", "Follows system by default, or switch manually"),
                badgeText = AlookLocale.modeLabel(this, AlookLocale.mode(this)),
                badgeTone = AlookTone.ACTIVE,
            ) {
                AlookLocale.showLanguagePicker(this) {
                    intent.putExtra(PAGE, Page.ACCOUNT.name)
                    recreate()
                }
            },
        )
        AlookUi.addGroupRow(botGroup, palette, AlookUi.actionRow(this, palette, tr("已配对设备", "Paired Devices"), tr("查看或管理当前账号下的所有设备", "View or manage all devices on this account")) {
            openCommunity(PhoneToolWebPage.DEVICES)
        })
        column.addView(botGroup)

        column.addView(AlookUi.sectionHeader(this, palette, tr("私服消息提醒", "Unread Alerts")))
        val notifyGroup = AlookUi.groupCard(this, palette)
        val alertRow = AlookUi.toggleRow(
            this,
            palette,
            title = tr("定期检查私服未读", "Check Unread Messages"),
            subtitle = tr("约每 15 分钟检查一次，系统通知不显示消息正文", "Checks every ~15 min; notifications hide message body"),
            checked = enabled(),
        ) { checked, switchView ->
            if (!checked) {
                setAlerts(false)
            } else if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                AlookUi.updateToggleSwitch(switchView, palette, false)
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 11)
            } else {
                setAlerts(true)
            }
        }
        alertsToggle = alertRow.getChildAt(alertRow.childCount - 1) as? FrameLayout
        AlookUi.addGroupRow(notifyGroup, palette, alertRow)
        AlookUi.addGroupRow(notifyGroup, palette, AlookUi.actionRow(this, palette, tr("发送本机测试通知", "Send Test Notification"), tr("验证当前系统通知通道是否正常", "Verify system notification channel works")) {
            InboxJob.notify(this, true)
        })
        column.addView(notifyGroup)

        column.addView(AlookUi.sectionHeader(this, palette, tr("隐私与缓存", "Privacy & Cache")))
        val cacheGroup = AlookUi.groupCard(this, palette)
        val captureFiles = cacheDir.listFiles { _, name -> name.startsWith("screen-") && name.endsWith(".jpg") }.orEmpty()
        val cacheKb = captureFiles.sumOf { it.length() } / 1024L
        var cachePill: LinearLayout? = null
        val cacheRow = AlookUi.actionRow(
            this,
            palette,
            title = tr("清理临时截图缓存", "Clear Temporary Screenshots"),
            subtitle = tr("仅清理本地快聊未发送的临时截图文件", "Removes unsent local Quick chat screenshot files"),
            badgeText = if (captureFiles.isEmpty()) "0 KB" else "${cacheKb.coerceAtLeast(1L)} KB",
            badgeTone = AlookTone.NEUTRAL,
            showChevron = false,
        ) {
            val files = cacheDir.listFiles { _, name -> name.startsWith("screen-") && name.endsWith(".jpg") }.orEmpty()
            if (ScreenChats.draftOpen) {
                Toast.makeText(this, tr("快聊草稿正在使用截图，请先发送或关闭", "A quick chat draft still uses a screenshot. Send or close it first"), Toast.LENGTH_LONG).show()
                return@actionRow
            }
            files.forEach { it.delete() }
            cachePill?.let { AlookUi.updatePill(it, palette, "0 KB", AlookTone.SUCCESS) }
            Toast.makeText(this, tr("已清理 ${files.size} 个临时截图", "Cleared ${files.size} temporary screenshots"), Toast.LENGTH_SHORT).show()
        }
        cachePill = cacheRow.getChildAt(cacheRow.childCount - 1) as? LinearLayout
        AlookUi.addGroupRow(cacheGroup, palette, cacheRow)
        column.addView(cacheGroup)
    }

    private fun preview() {
        column.addView(PhoneLiveView(this, palette).view)
        val miniGroup = AlookUi.groupCard(this, palette)
        AlookUi.addGroupRow(miniGroup, palette, AlookUi.toggleRow(
            this,
            palette,
            title = tr("实时小窗", "Live window"),
            subtitle = tr("Bot 操作虚拟屏时，在屏幕边上显示画面，可拖动", "Shows the picture at the screen edge while a bot works. You can drag it"),
            checked = PhoneControlHost.miniView(this),
        ) { checked, _ -> PhoneControlHost.setMiniView(this, checked) })
        column.addView(miniGroup)

        val hero = AlookUi.card(this, palette)
        val headerRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            }
        }
        val titleView = TextView(this).apply {
            text = tr("桌面虚拟屏共享", "Desktop Virtual Display Share")
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val statePill = AlookUi.pill(this, palette, tr("未共享", "Not Sharing"), AlookTone.NEUTRAL)
        headerRow.addView(titleView)
        headerRow.addView(statePill)
        hero.addView(headerRow)

        val readinessRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(14)
            }
        }
        val machinePill = AlookUi.pill(this, palette, tr("本机离线", "Device Offline"), AlookTone.NEUTRAL)
        val virtualPill = AlookUi.pill(this, palette, tr("虚拟屏未启动", "Display Inactive"), AlookTone.NEUTRAL)
        readinessRow.addView(machinePill)
        readinessRow.addView(View(this), LinearLayout.LayoutParams(dp(8), 1))
        readinessRow.addView(virtualPill)
        hero.addView(readinessRow)

        val shareBtn = AlookUi.button(this, palette, tr("向本人桌面共享虚拟屏", "Share Virtual Display to Desktop"), style = "primary") {
            val service = PhoneControlService.current
            when {
                service?.preview?.sharing == true -> service.sharePreview(false)
                service?.display?.state !is PhoneDisplayState.Virtual || !AndroidMachine.online() ->
                    Toast.makeText(this, tr("请先连接本机、启用虚拟屏并开启远程手机控制", "Connect device, enable virtual display, and turn on remote phone control first"), Toast.LENGTH_LONG).show()
                else -> AlertDialog.Builder(this)
                    .setTitle(tr("共享当前虚拟屏？", "Share current virtual display?"))
                    .setMessage(tr("本人账号的桌面可查看虚拟屏画面。锁屏或接管到主屏时暂停，结束控制或断线后停止共享。", "Your desktop can view the virtual display. It pauses on lock or takeover, and stops when control ends or the connection drops."))
                    .setNegativeButton(tr("取消", "Cancel"), null)
                    .setPositiveButton(tr("共享", "Share")) { _, _ ->
                        if (PhoneControlService.current === service && AndroidMachine.online() &&
                            service.display?.state is PhoneDisplayState.Virtual
                        ) {
                            service.sharePreview(true)
                        }
                    }
                    .show()
            }
        }
        hero.addView(shareBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        column.addView(hero)

        fun refresh() {
            if (isFinishing || isDestroyed || !hero.isAttachedToWindow) return
            val service = PhoneControlService.current
            val sharing = service?.preview?.sharing == true
            val online = AndroidMachine.online()
            val virtualReady = service?.display?.state is PhoneDisplayState.Virtual
            AlookUi.updatePill(
                statePill,
                palette,
                if (sharing) tr("正在共享", "Sharing") else tr("未共享", "Not Sharing"),
                if (sharing) AlookTone.ACTIVE else AlookTone.NEUTRAL,
            )
            AlookUi.updatePill(
                machinePill,
                palette,
                if (online) tr("本机在线", "Device Online") else tr("本机离线", "Device Offline"),
                if (online) AlookTone.SUCCESS else AlookTone.NEUTRAL,
            )
            AlookUi.updatePill(
                virtualPill,
                palette,
                if (virtualReady) tr("虚拟屏就绪", "Display Ready") else tr("虚拟屏未启动", "Display Inactive"),
                if (virtualReady) AlookTone.SUCCESS else AlookTone.NEUTRAL,
            )
            shareBtn.text = if (sharing) tr("停止桌面预览", "Stop Desktop Preview") else tr("向本人桌面共享虚拟屏", "Share Virtual Display to Desktop")
            AlookUi.styleButton(shareBtn, palette, if (sharing) "danger" else "primary", enabled = true)
            hero.postDelayed(::refresh, 1000)
        }
        hero.post(::refresh)

        val infoCard = AlookUi.card(this, palette, paddingDp = 14)
        infoCard.addView(
            AlookUi.bodyText(
                this,
                palette,
                tr(
                    "共享后，桌面能看到虚拟屏画面和最近的操作，不写入消息或云端存储。锁屏或接管主屏时暂停，停止控制或断线后撤回共享。需本人确认的界面不会回传。桌面随时可以接管，不需要先共享。",
                    "Your desktop then sees the virtual display and the last steps. Nothing is stored in chat or cloud. Sharing pauses on lock or takeover and stops when control ends or the connection drops. Pages that need you are never sent. Your desktop can take over at any time, even without sharing.",
                ),
            ),
        )
        column.addView(infoCard)
    }

    private fun control() {
        val hero = AlookUi.card(this, palette)
        val statusHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(6)
            }
        }
        val statusDot = AlookUi.dot(this, 8, palette.offline).apply {
            (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(8)
        }
        val statusTitle = TextView(this).apply {
            text = tr("远程手机控制已关闭", "Remote Phone Control Off")
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val statusPill = AlookUi.pill(this, palette, tr("待机", "Idle"), AlookTone.NEUTRAL, showDot = false)
        statusHeader.addView(statusDot)
        statusHeader.addView(statusTitle)
        statusHeader.addView(statusPill)
        hero.addView(statusHeader)

        val statusDesc = AlookUi.bodyText(this, palette, tr("开启后，在网页/桌面端已授权访问此设备的 Bot 可直接通过设备通道操作本机，无需绑定私聊。", "When enabled, bots granted access to this device can control it directly over the device channel without DM binding.")).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(12)
            }
        }
        hero.addView(statusDesc)

        val envRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(16)
            }
        }
        val accessPill = AlookUi.pill(this, palette, tr("无障碍", "Access"), AlookTone.NEUTRAL)
        val notifyPill = AlookUi.pill(this, palette, tr("通知", "Alerts"), AlookTone.NEUTRAL)
        val onlinePill = AlookUi.pill(this, palette, tr("本机", "Device"), AlookTone.NEUTRAL)
        envRow.addView(accessPill)
        envRow.addView(View(this), LinearLayout.LayoutParams(dp(6), 1))
        envRow.addView(notifyPill)
        envRow.addView(View(this), LinearLayout.LayoutParams(dp(6), 1))
        envRow.addView(onlinePill)
        hero.addView(envRow)

        val primaryAction = AlookUi.button(this, palette, tr("开启远程手机控制", "Enable Remote Phone Control"), style = "primary") {
            val service = LocalControl.connected
            if (service == null) {
                Toast.makeText(this, tr("请先在系统无障碍中启用 Alook", "Enable Alook in Accessibility settings first"), Toast.LENGTH_LONG).show()
                return@button
            }
            if (service.remoteControlEnabled) {
                service.stopRemoteControl()
                Toast.makeText(this, tr("已关闭远程手机控制", "Remote phone control disabled"), Toast.LENGTH_SHORT).show()
            } else {
                service.setRemoteControl(true)
                Toast.makeText(
                    this,
                    when {
                        !service.remoteControlEnabled -> tr("系统暂时不允许开启，请重试", "Android did not allow this yet. Try again.")
                        PhoneControlService.canNotify(this) -> tr("已开启远程手机控制", "Remote phone control enabled")
                        else -> tr("已开启。通知未允许，敏感操作无法确认，会直接返回未执行", "Enabled. Notifications are off, so sensitive actions cannot be confirmed and will not run")
                    },
                    Toast.LENGTH_LONG,
                ).show()
            }
        }
        hero.addView(primaryAction, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        column.addView(hero)

        MissedConfirmation.last(this)?.let { missed ->
            val card = AlookUi.card(this, palette, paddingDp = 14)
            card.addView(AlookUi.pill(this, palette, tr("有操作未执行", "An action was not done"), AlookTone.WARNING))
            card.addView(AlookUi.bodyText(this, palette, missed, muted = false).apply { setPadding(0, dp(8), 0, dp(10)) })
            card.addView(AlookUi.button(this, palette, tr("知道了", "Got it"), style = "secondary") {
                MissedConfirmation.clear(this)
                column.removeView(card)
            })
            column.addView(card)
        }

        fun refresh() {
            if (isFinishing || isDestroyed || !hero.isAttachedToWindow) return
            val active = LocalControl.connected?.remoteControlEnabled == true
            AlookUi.updateDot(statusDot, if (active) palette.success else palette.offline)
            statusTitle.text = if (active) tr("远程手机控制已开启", "Remote Phone Control On") else tr("远程手机控制已关闭", "Remote Phone Control Off")
            AlookUi.updatePill(
                statusPill,
                palette,
                if (active) tr("运行中", "Active") else tr("待机", "Idle"),
                if (active) AlookTone.SUCCESS else AlookTone.NEUTRAL,
            )
            statusDesc.text = if (active) {
                tr("已授权访问此设备的 Bot 可通过设备通道直接调用本机工具。", "Bots granted access to this device can invoke phone tools directly.")
            } else {
                tr("开启后，在网页/桌面端已授权访问此设备的 Bot 可直接通过设备通道操作本机，无需绑定私聊。", "When enabled, bots granted access to this device can control it directly over the device channel without DM binding.")
            }

            val accessOn = LocalControl.connected != null
            val notifyOn = PhoneControlService.canNotify(this)
            val online = AndroidMachine.online()
            AlookUi.updatePill(accessPill, palette, if (accessOn) tr("无障碍已连", "Access On") else tr("无障碍未启", "Access Off"), if (accessOn) AlookTone.SUCCESS else AlookTone.WARNING)
            AlookUi.updatePill(notifyPill, palette, if (notifyOn) tr("通知已允", "Alerts On") else tr("通知未允", "Alerts Off"), if (notifyOn) AlookTone.SUCCESS else AlookTone.WARNING)
            AlookUi.updatePill(onlinePill, palette, if (online) tr("本机在线", "Online") else tr("本机离线", "Offline"), if (online) AlookTone.SUCCESS else AlookTone.NEUTRAL)

            primaryAction.text = if (active) tr("关闭远程手机控制", "Disable Remote Phone Control") else tr("开启远程手机控制", "Enable Remote Phone Control")
            AlookUi.styleButton(primaryAction, palette, if (active) "danger" else "primary", enabled = true)
            hero.postDelayed(::refresh, 1000)
        }
        hero.post(::refresh)

        column.addView(AlookUi.sectionHeader(this, palette, tr("本机调试操作", "Local Debug Actions")))
        val debugCard = AlookUi.card(this, palette, paddingDp = 14)
        val row1 = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            }
        }
        val row2 = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        }
        fun addDebugChip(row: LinearLayout, label: String, hasEndMargin: Boolean, onClick: () -> Unit) {
            val chip = AlookUi.chip(this, palette, label, active = false, onClick = onClick)
            row.addView(chip, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                if (hasEndMargin) marginEnd = dp(8)
            })
        }
        addDebugChip(row1, tr("截图预览", "Screenshot"), true) { runAction("screenshot") }
        addDebugChip(row1, tr("点击坐标", "Tap"), true) {
            AlookUi.promptInput(this, tr("点击位置", "Tap Coordinates"), tr("横坐标 纵坐标，例如 540 1200", "X Y, e.g. 540 1200")) { runAction("tap $it") }
        }
        addDebugChip(row1, tr("滑动路径", "Swipe"), false) {
            AlookUi.promptInput(this, tr("滑动路径", "Swipe Path"), tr("起点X 起点Y 终点X 终点Y", "startX startY endX endY")) { runAction("swipe $it") }
        }
        addDebugChip(row2, tr("返回上一页", "Back"), true) { runAction("back") }
        addDebugChip(row2, tr("回到桌面", "Home"), false) { runAction("home") }
        debugCard.addView(row1)
        debugCard.addView(row2)
        column.addView(debugCard)

        column.addView(AlookUi.sectionHeader(this, palette, tr("权限与诊断", "Permissions & Diagnostics")))
        val navGroup = AlookUi.groupCard(this, palette)
        AlookUi.addGroupRow(navGroup, palette, AlookUi.actionRow(this, palette, tr("手机权限与虚拟屏", "Permissions & virtual display"), tr("配置无障碍、通知权限与 Shizuku 虚拟屏", "Configure Accessibility, notifications & Shizuku")) {
            PhoneSettings.open(this, PhoneTool.PERMISSIONS)
        })
        AlookUi.addGroupRow(navGroup, palette, AlookUi.actionRow(this, palette, tr("手机诊断", "Device Diagnostics"), tr("查看权限、连接与虚拟屏实时状态", "Check live permission, connection & display status")) {
            PhoneSettings.open(this, PhoneTool.DIAGNOSTICS)
        })
        column.addView(navGroup)

        column.addView(AlookUi.sectionHeader(this, palette, tr("安全边界", "Safety Boundaries")))
        val safetyCard = AlookUi.card(this, palette, paddingDp = 14)
        safetyCard.addView(
            AlookUi.bodyText(
                this,
                palette,
                tr(
                    "普通读屏、点击、输入与跨应用可连续执行；写文件、回复通知、修改系统参数与进入支付/授权界面需逐次确认。锁屏或 90 秒内未确认时不会执行，助手会收到原因，手机上会保留一条提示。常驻通知可随时停止控制。",
                    "Reading, tapping, typing, and switching apps run continuously. Writing files, replying to notifications, changing settings, and payment/auth screens need approval each time. If the phone is locked or nobody confirms within 90 seconds, the action does not run, the bot gets the reason, and a notice stays on this phone. Stop control at any time from the persistent notification.",
                ),
            ),
        )
        column.addView(safetyCard)
    }

    private fun updates() {
        val card = AlookUi.card(this, palette)
        card.addView(TextView(this).apply {
            text = "Alook ${BuildConfig.VERSION_NAME}"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(6)
            }
        })
        card.addView(
            AlookUi.bodyText(
                this,
                palette,
                tr(
                    "更新检查固定校验私服 HTTPS 域名、SHA-256、包名与签名，最终安装由系统安装器确认。",
                    "Updates verify the private server HTTPS host, SHA-256 checksum, package name, and signature before opening the system installer.",
                ),
            ).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = dp(16)
                }
            },
        )
        card.addView(
            AlookUi.button(this, palette, tr("立即检查更新", "Check Now"), style = "primary") { PrivateUpdate.checkNow(this) },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
        )
        column.addView(card)
    }

    private fun runAction(command: String) {
        val service = LocalControl.connected
        if (service == null) {
            Toast.makeText(this, tr("请先启用 Alook 无障碍", "Enable Alook Accessibility first"), Toast.LENGTH_LONG).show()
            return
        }
        service.begin(command)?.let { Toast.makeText(this, it, Toast.LENGTH_LONG).show() }
    }

    private fun enabled() = getSystemService(JobScheduler::class.java).getPendingJob(112) != null

    private fun setAlerts(on: Boolean) {
        val jobs = getSystemService(JobScheduler::class.java)
        if (on) {
            jobs.schedule(
                JobInfo.Builder(112, ComponentName(this, InboxJob::class.java))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPeriodic(900000L)
                    .setPersisted(true)
                    .build(),
            )
        } else {
            jobs.cancel(112)
            getSystemService(NotificationManager::class.java).cancel(112)
        }
        val active = enabled()
        alertsToggle?.let { AlookUi.updateToggleSwitch(it, palette, active) }
    }

    override fun onRequestPermissionsResult(code: Int, names: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, names, results)
        if (code != 11) return
        if (results.firstOrNull() == PackageManager.PERMISSION_GRANTED) setAlerts(true)
        else Toast.makeText(this, tr("未获得通知权限，请在系统设置中允许 Alook 通知", "Notifications are off. Allow Alook notifications in system settings"), Toast.LENGTH_LONG).show()
    }
}

class InboxJob : JobService() {
    private var pending = AtomicBoolean()
    override fun onStartJob(params: JobParameters): Boolean {
        val active = AtomicBoolean(true)
        pending = active
        Thread {
            val unread = runCatching {
                val items = PersonalApi().request("users/me/attention?limit=1").getJSONArray("scopes")
                (0 until items.length()).any {
                    val s = items.getJSONObject(it)
                    s.optBoolean("ordinaryUnread") || s.optInt("attentionCount") > 0
                }
            }.getOrNull()
            Handler(mainLooper).post {
                if (active.getAndSet(false)) {
                    if (unread == true) notify(this, false)
                    else if (unread == false) getSystemService(NotificationManager::class.java).cancel(112)
                    jobFinished(params, false)
                }
            }
        }.start()
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        pending.set(false)
        return false
    }

    companion object {
        fun notify(ctx: Context, test: Boolean) {
            val nm = ctx.getSystemService(NotificationManager::class.java)
            if (!nm.areNotificationsEnabled()) {
                if (test) Toast.makeText(ctx, ctx.tr("请先允许通知", "Allow notifications first"), Toast.LENGTH_SHORT).show()
                return
            }
            if (Build.VERSION.SDK_INT >= 26) {
                nm.createNotificationChannel(NotificationChannel("personal", ctx.tr("私服提醒", "Private Server Alerts"), NotificationManager.IMPORTANCE_DEFAULT))
            }
            val tap = PendingIntent.getActivity(ctx, 0, Intent(ctx, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
            val notice = androidx.core.app.NotificationCompat.Builder(ctx, "personal")
                .setSmallIcon(android.R.drawable.ic_dialog_email)
                .setContentTitle("Alook")
                .setContentText(if (test) ctx.tr("测试通知", "Test notification") else ctx.tr("有未读消息，点击查看", "New unread messages — tap to view"))
                .setContentIntent(tap)
                .setOnlyAlertOnce(true)
                .setAutoCancel(true)
                .build()
            nm.notify(if (test) 113 else 112, notice)
        }
    }
}
