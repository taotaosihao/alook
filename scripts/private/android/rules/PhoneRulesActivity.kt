package ai.alook.android

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import org.json.JSONObject

class PhoneRulesActivity : Activity() {
    private lateinit var store: PhoneRuleStore
    private var changing = false

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AlookLocale.wrap(newBase))
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        store = PhoneRuleStore(this)
    }

    override fun onResume() {
        super.onResume()
        PhoneRuleService.engine?.refresh()
        render()
    }

    private fun render() {
        val palette = alookPalette()
        val column = AlookUi.page(
            this,
            tr("手机规则", "Phone rules"),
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
            text = if (running) tr("规则正在运行", "Rules are running") else tr("规则未运行", "Rules are not running")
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
        hero.addView(AlookUi.bodyText(this, palette, tr("手机上发生指定事件时，把指令发给你的助手。", "When something happens on this phone, send an instruction to your bot.")).apply {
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
            setRunning(PhoneRuleService.engine == null)
        }
        if (changing) {
            toggleBtn.text = if (running) tr("正在停止…", "Stopping…") else tr("正在启动…", "Starting…")
            AlookUi.styleButton(toggleBtn, palette, "secondary", enabled = false)
        }
        val addBtn = AlookUi.button(this, palette, tr("新增规则", "New Rule"), style = "secondary") { startActivity(PhoneRuleEditor.intent(this)) }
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
                val label = ruleSummary(selector)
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
                        manage(rule)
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
                requestPermissions(buildList {
                    add(Manifest.permission.ACCESS_FINE_LOCATION)
                    add(Manifest.permission.ACCESS_COARSE_LOCATION)
                    if (android.os.Build.VERSION.SDK_INT >= 31) add(Manifest.permission.BLUETOOTH_CONNECT)
                }.toTypedArray(), 2)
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
                if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
                    Toast.makeText(this, tr("请先允许定位权限", "Allow location first"), Toast.LENGTH_LONG).show()
                } else requestPermissions(arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION), 3)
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

    private fun setRunning(running: Boolean) {
        if (running && !PhoneControlService.canNotify(this)) {
            if (android.os.Build.VERSION.SDK_INT >= 33) requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
            else notificationsOff()
            return
        }
        changing = true
        render()
        if (running) startForegroundService(Intent(this, PhoneRuleService::class.java))
        else startService(Intent(this, PhoneRuleService::class.java).setAction("stop"))
        window.decorView.postDelayed({
            changing = false
            if (!isFinishing && !isDestroyed) render()
        }, 500)
    }

    private fun notificationsOff() = Toast.makeText(this,
        tr("规则运行需要通知权限，请在系统设置中允许 Alook 通知", "Rules need notifications. Allow them for Alook in system settings"), Toast.LENGTH_LONG).show()

    override fun onRequestPermissionsResult(code: Int, names: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, names, results)
        val granted = results.isNotEmpty() && results.all { it == PackageManager.PERMISSION_GRANTED }
        when {
            code == 1 && granted -> setRunning(true)
            code == 1 -> notificationsOff()
            else -> {
                if (!granted) Toast.makeText(this, tr("未获得全部权限，可在系统设置的应用权限中开启", "Not all permissions were granted. You can allow them in the system app settings"), Toast.LENGTH_LONG).show()
                PhoneRuleService.engine?.refresh()
                render()
            }
        }
    }

    private fun manage(rule: JSONObject) {
        val enabled = rule.optBoolean("enabled")
        val title = ruleSummary(rule.getJSONObject("selector"))
        AlertDialog.Builder(this).setTitle(title).setItems(arrayOf(
            tr("编辑", "Edit"),
            if (enabled) tr("停用", "Turn off") else tr("启用", "Turn on"),
            tr("删除", "Delete"),
        )) { _, action ->
            when (action) {
                0 -> startActivity(PhoneRuleEditor.intent(this, rule.getString("id")))
                1 -> {
                    store.save(rule.put("enabled", !enabled))
                    PhoneRuleService.engine?.refresh()
                    render()
                }
                else -> AlertDialog.Builder(this)
                    .setTitle(tr("删除这条规则？", "Delete this rule?"))
                    .setMessage(title + "\n" + rule.getString("instruction").take(200))
                    .setNegativeButton(tr("取消", "Cancel"), null)
                    .setPositiveButton(tr("删除", "Delete")) { _, _ ->
                        store.delete(rule.getString("id"))
                        PhoneRuleService.engine?.refresh()
                        render()
                    }
                    .show()
            }
        }.show()
    }

    override fun onDestroy() {
        store.close()
        super.onDestroy()
    }
}
