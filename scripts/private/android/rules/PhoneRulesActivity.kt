package ai.alook.android

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup
import android.widget.ArrayAdapter
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import org.json.JSONObject
import java.util.UUID

class PhoneRulesActivity : Activity() {
    private lateinit var store: PhoneRuleStore

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AlookLocale.wrap(newBase))
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        store = PhoneRuleStore(this)
        render()
    }

    private fun render() {
        val palette = alookPalette()
        val column = AlookUi.page(
            this,
            tr("手机规则", "Phone Rules"),
            tr("仅在本机匹配，离线事件不补发", "Matched on-device only; offline events are not replayed"),
        ) { finish() }
        val running = PhoneRuleService.engine != null

        val hero = AlookUi.card(this, palette)
        val heroHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            }
        }
        heroHeader.addView(TextView(this).apply {
            text = if (running) tr("规则引擎运行中", "Rule Engine Running") else tr("规则引擎已停止", "Rule Engine Stopped")
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        heroHeader.addView(
            AlookUi.pill(
                this,
                palette,
                if (running) tr("运行中", "Running") else tr("待机", "Idle"),
                if (running) AlookTone.SUCCESS else AlookTone.NEUTRAL,
            ),
        )
        hero.addView(heroHeader)
        hero.addView(AlookUi.bodyText(this, palette, tr("基于通知、电量、网络、蓝牙与围栏触发助手任务。通知正文默认不附带。", "Trigger assistant tasks from notifications, battery, Wi-Fi, Bluetooth, or geofences. Notification body is omitted by default.")).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(14)
            }
        })

        val actionRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        val toggleBtn = AlookUi.button(
            this,
            palette,
            if (running) tr("停止规则", "Stop Rules") else tr("运行规则", "Start Rules"),
            style = if (running) "danger" else "primary",
        ) {
            if (PhoneRuleService.engine == null) {
                if (!PhoneControlService.canNotify(this)) {
                    requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
                    return@button
                }
                startForegroundService(Intent(this, PhoneRuleService::class.java))
            } else {
                startService(Intent(this, PhoneRuleService::class.java).setAction("stop"))
            }
            window.decorView.postDelayed({ if (!isFinishing && !isDestroyed) render() }, 300)
        }
        val addBtn = AlookUi.button(this, palette, tr("新增规则", "New Rule"), style = "secondary") { create() }
        actionRow.addView(toggleBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })
        actionRow.addView(addBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        hero.addView(actionRow)
        column.addView(hero)

        column.addView(AlookUi.sectionHeader(this, palette, tr("已配置规则", "Configured Rules")))
        val rules = store.rules()
        if (rules.isEmpty()) {
            val emptyCard = AlookUi.card(this, palette, paddingDp = 14)
            emptyCard.addView(AlookUi.bodyText(this, palette, tr("还没有配置任何触发规则，点击上方「新增规则」创建。", "No rules yet. Tap \"New Rule\" above to create one.")))
            column.addView(emptyCard)
        } else {
            val group = AlookUi.groupCard(this, palette)
            for (rule in rules) {
                val selector = rule.getJSONObject("selector")
                val label = selector.optString("alias").ifBlank { selector.getString("type") }
                val enabled = rule.optBoolean("enabled")
                AlookUi.addGroupRow(
                    group,
                    palette,
                    AlookUi.actionRow(
                        this,
                        palette,
                        title = label,
                        subtitle = rule.getString("instruction"),
                        badgeText = if (enabled) tr("已启用", "Enabled") else tr("已停用", "Disabled"),
                        badgeTone = if (enabled) AlookTone.SUCCESS else AlookTone.NEUTRAL,
                    ) {
                        AlertDialog.Builder(this)
                            .setTitle(label)
                            .setMessage(rule.getString("instruction"))
                            .setPositiveButton(if (enabled) tr("停用", "Disable") else tr("启用", "Enable")) { _, _ ->
                                store.save(rule.put("enabled", !enabled))
                                PhoneRuleService.engine?.refresh()
                                render()
                            }
                            .setNeutralButton(tr("删除", "Delete")) { _, _ ->
                                store.delete(rule.getString("id"))
                                PhoneRuleService.engine?.refresh()
                                render()
                            }
                            .setNegativeButton(tr("关闭", "Close"), null)
                            .show()
                    },
                )
            }
            column.addView(group)
        }

        column.addView(AlookUi.sectionHeader(this, palette, tr("事件权限", "Event Permissions")))
        val permGroup = AlookUi.groupCard(this, palette)
        AlookUi.addGroupRow(
            permGroup,
            palette,
            AlookUi.actionRow(
                this,
                palette,
                tr("定位与蓝牙权限", "Location & Bluetooth"),
                tr("用于 Wi-Fi、蓝牙设备与地理围栏事件匹配", "Required for Wi-Fi, Bluetooth, and geofence triggers"),
            ) {
                requestPermissions(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.BLUETOOTH_CONNECT), 2)
            },
        )
        AlookUi.addGroupRow(
            permGroup,
            palette,
            AlookUi.actionRow(
                this,
                palette,
                tr("后台位置权限", "Background Location"),
                tr("允许在锁屏或后台持续监测地理围栏", "Allows geofence monitoring while locked or in background"),
            ) {
                requestPermissions(arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION), 3)
            },
        )
        column.addView(permGroup)

        column.addView(AlookUi.sectionHeader(this, palette, tr("最近命中", "Recent Matches")))
        val recentCard = AlookUi.card(this, palette, paddingDp = 14)
        val recent = store.recent()
        recentCard.addView(TextView(this).apply {
            text = if (recent.isEmpty()) tr("暂无命中记录", "No matches yet") else recent.joinToString("\n")
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            typeface = AlookUi.monoTypeface
            setTextColor(palette.mutedForeground)
            setLineSpacing(0f, 1.35f)
        })
        column.addView(recentCard)
    }

    private fun create() {
        val palette = alookPalette()
        val types = listOf("notification", "charging", "battery", "wifi", "bluetooth", "headset", "display", "app_open", "geofence", "timer")
        val labels = listOf(
            tr("应用通知", "App notification"),
            tr("充电状态", "Charging state"),
            tr("电量阈值", "Battery threshold"),
            "Wi-Fi",
            tr("蓝牙", "Bluetooth"),
            tr("有线/USB耳机", "Wired / USB headset"),
            tr("亮屏/息屏/解锁", "Screen on / off / unlock"),
            tr("前台应用", "Foreground app"),
            tr("地理围栏", "Geofence"),
            tr("每天定时", "Daily timer"),
        )
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(12), dp(20), dp(8))
        }
        val type = Spinner(this).apply {
            adapter = ArrayAdapter(this@PhoneRulesActivity, android.R.layout.simple_spinner_dropdown_item, labels)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            }
        }
        column.addView(type)

        fun edit(hint: String, initial: String = "") = AlookUi.inputField(this, palette, hint, minLines = 1).apply {
            setText(initial)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            }
            column.addView(this)
        }

        val value = edit(tr("包名 / SSID / 蓝牙设备名 / 围栏别名 / 时间HH:mm", "Package / SSID / Bluetooth name / Alias / HH:mm"))
        val edge = Spinner(this).apply {
            adapter = ArrayAdapter(
                this@PhoneRulesActivity,
                android.R.layout.simple_spinner_dropdown_item,
                listOf(
                    tr("接入/充电/进入/低于/亮屏", "Connect / Charge / Enter / Below / Screen on"),
                    tr("断开/放电/离开/高于/息屏", "Disconnect / Unplug / Exit / Above / Screen off"),
                    tr("解锁", "Unlock"),
                ),
            )
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            }
        }
        column.addView(edge)
        val number = edit(tr("电量百分比或围栏半径（米）", "Battery % or geofence radius (m)"), "20")
        val cooldown = edit(tr("冷却秒数", "Cooldown (seconds)"), "60")
        val instruction = edit(tr("发送给助手的指令", "Instruction for assistant"))

        var controlEnabled = false
        var summaryEnabled = false
        val toggleGroup = AlookUi.groupCard(this, palette)
        AlookUi.addGroupRow(
            toggleGroup,
            palette,
            AlookUi.toggleRow(
                this,
                palette,
                tr("联动手机工具", "Allow phone tools"),
                tr("须已开启本机远程手机控制", "Requires remote phone control to be enabled"),
                false,
            ) { checked, _ ->
                controlEnabled = checked
            },
        )
        AlookUi.addGroupRow(
            toggleGroup,
            palette,
            AlookUi.toggleRow(
                this,
                palette,
                tr("附带通知标题与摘要", "Include notification summary"),
                tr("默认不附带通知正文", "Notification body is omitted by default"),
                false,
            ) { checked, _ ->
                summaryEnabled = checked
            },
        )
        column.addView(toggleGroup)

        Thread {
            val bots = runCatching { ScreenChats.ownBots(PersonalApi()) }.getOrElse {
                runOnUiThread { Toast.makeText(this, tr("先登录并连接网络", "Sign in and connect to the network first"), Toast.LENGTH_LONG).show() }
                return@Thread
            }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                var selectedBotId = ScreenBotPreference.id(this)?.takeIf { id -> bots.any { it.getString("id") == id } }
                    ?: bots.firstOrNull()?.getString("id")
                val botRowBtn = AlookUi.button(
                    this,
                    palette,
                    bots.firstOrNull { it.getString("id") == selectedBotId }?.let {
                        tr("目标助手：${it.getString("name")} ▾", "Assistant: ${it.getString("name")} ▾")
                    } ?: tr("选择目标助手 ▾", "Select assistant ▾"),
                    style = "secondary",
                ) {}
                botRowBtn.setOnClickListener {
                    val items = bots.map { obj ->
                        AlookBotItem(
                            id = obj.getString("id"),
                            name = obj.getString("name"),
                            subtitle = obj.optString("description").ifBlank { tr("本人私聊助手", "Personal DM assistant") },
                            online = true,
                        )
                    }
                    AlookUi.showBotPicker(
                        activity = this,
                        title = tr("选择规则目标助手", "Select Rule Assistant"),
                        bots = items,
                        selectedId = selectedBotId,
                        defaultId = ScreenBotPreference.id(this),
                        showDefaultToggle = false,
                        initialRememberDefault = false,
                    ) { picked, _ ->
                        selectedBotId = picked.id
                        botRowBtn.text = tr("目标助手：${picked.name} ▾", "Assistant: ${picked.name} ▾")
                    }
                }
                column.addView(botRowBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

                val dialog = AlertDialog.Builder(this)
                    .setTitle(tr("新增手机规则", "New Phone Rule"))
                    .setView(ScrollView(this).apply { addView(column) })
                    .setNegativeButton(tr("取消", "Cancel"), null)
                    .setPositiveButton(tr("保存", "Save"), null)
                    .show()
                dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                    runCatching {
                        val botId = requireNotNull(selectedBotId) { tr("请先选择目标助手", "Please select an assistant") }
                        require(bots.isNotEmpty() && instruction.text.isNotBlank())
                        val id = UUID.randomUUID().toString()
                        val kind = types[type.selectedItemPosition]
                        val first = edge.selectedItemPosition == 0
                        val selector = JSONObject().put("type", kind)
                        val text = value.text.toString().trim()
                        when (kind) {
                            "notification", "app_open" -> {
                                require(text.matches(Regex("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z0-9_]+)+")))
                                selector.put("packageName", text)
                            }
                            "charging" -> selector.put("charging", first)
                            "battery" -> {
                                val percent = number.text.toString().toInt()
                                require(percent in 1..100)
                                selector.put("percent", percent).put("direction", if (first) "below" else "above")
                            }
                            "wifi", "bluetooth" -> {
                                selector.put("connected", first)
                                if (text.isNotEmpty()) selector.put(if (kind == "wifi") "ssid" else "deviceName", text)
                            }
                            "headset" -> selector.put("plugged", first)
                            "display" -> selector.put("state", listOf("on", "off", "unlock")[edge.selectedItemPosition])
                            "timer" -> {
                                java.time.LocalTime.parse(text)
                                selector.put("time", text)
                            }
                            "geofence" -> {
                                require(text.isNotBlank() && checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED)
                                val manager = getSystemService(LocationManager::class.java)
                                val location = manager.getProviders(true)
                                    .mapNotNull { runCatching { manager.getLastKnownLocation(it) }.getOrNull() }
                                    .maxByOrNull { it.elapsedRealtimeNanos } ?: error(tr("等待定位后重试", "Waiting for location; try again"))
                                val radius = number.text.toString().toDouble()
                                require(radius in 50.0..10000.0)
                                selector.put("ruleId", id)
                                    .put("revision", 1)
                                    .put("alias", text)
                                    .put("latitude", location.latitude)
                                    .put("longitude", location.longitude)
                                    .put("radiusMeters", radius)
                                    .put("entering", first)
                            }
                        }
                        val seconds = cooldown.text.toString().toLong()
                        require(seconds in 0..86400)
                        store.save(
                            JSONObject()
                                .put("id", id)
                                .put("enabled", true)
                                .put("selector", selector)
                                .put("botId", botId)
                                .put("instruction", instruction.text.toString())
                                .put("includeSummary", summaryEnabled)
                                .put("phoneControl", controlEnabled)
                                .put("cooldownMs", seconds * 1000),
                        )
                        PhoneRuleService.engine?.refresh()
                        dialog.dismiss()
                        render()
                    }.onFailure { Toast.makeText(this, it.message ?: tr("检查必填项和事件参数", "Check required fields and parameters"), Toast.LENGTH_LONG).show() }
                }
            }
        }.start()
    }

    override fun onDestroy() {
        store.close()
        super.onDestroy()
    }
}
