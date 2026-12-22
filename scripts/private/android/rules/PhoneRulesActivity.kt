package ai.alook.android

import android.app.*
import android.content.Intent
import android.os.Bundle
import android.widget.*
import android.Manifest
import android.content.pm.PackageManager
import android.location.LocationManager
import org.json.JSONObject
import java.util.UUID

class PhoneRulesActivity : Activity() {
    private lateinit var store: PhoneRuleStore
    override fun onCreate(state: Bundle?) { super.onCreate(state); store = PhoneRuleStore(this); render() }
    private fun render() {
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; phoneInsets() }
        fun button(text: String, action: () -> Unit) { layout.addView(Button(this).apply { this.text = text; setOnClickListener { action() } }) }
        layout.addView(TextView(this).apply { text = "手机规则\n只在本机匹配，离线事件不补发。通知正文默认不附带。"; textSize = 18f })
        button(if (PhoneRuleService.engine == null) "运行规则" else "停止规则") {
            if (PhoneRuleService.engine == null) {
                if (!PhoneControlService.canNotify(this)) { requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1); return@button }
                startForegroundService(Intent(this, PhoneRuleService::class.java))
            } else startService(Intent(this, PhoneRuleService::class.java).setAction("stop"))
        }
        button("新增规则") { create() }
        button("事件权限") { requestPermissions(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.BLUETOOTH_CONNECT), 2) }
        button("后台位置权限") { requestPermissions(arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION), 3) }
        for (rule in store.rules()) {
            val label = rule.getJSONObject("selector").optString("alias").ifBlank { rule.getJSONObject("selector").getString("type") }
            button("${if(rule.optBoolean("enabled")) "已启用" else "已停用"} · $label") {
                AlertDialog.Builder(this).setTitle(label).setMessage(rule.getString("instruction"))
                    .setPositiveButton(if(rule.optBoolean("enabled")) "停用" else "启用") { _, _ -> store.save(rule.put("enabled", !rule.optBoolean("enabled"))); PhoneRuleService.engine?.refresh(); render() }
                    .setNeutralButton("删除") { _, _ -> store.delete(rule.getString("id")); PhoneRuleService.engine?.refresh(); render() }.setNegativeButton("关闭", null).show()
            }
        }
        layout.addView(TextView(this).apply { text = "最近命中\n" + store.recent().joinToString("\n") })
        setContentView(ScrollView(this).apply { addView(layout) })
    }
    private fun create() {
        val types = listOf("notification", "charging", "battery", "wifi", "bluetooth", "headset", "display", "app_open", "geofence", "timer")
        val labels = listOf("应用通知", "充电状态", "电量阈值", "Wi-Fi", "蓝牙", "有线/USB耳机", "亮屏/息屏/解锁", "前台应用", "地理围栏", "每天定时")
        val column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(24, 12, 24, 12) }
        val type = Spinner(this).apply { adapter = ArrayAdapter(this@PhoneRulesActivity, android.R.layout.simple_spinner_dropdown_item, labels) }; column.addView(type)
        fun edit(hint: String, initial: String = "") = EditText(this).apply { this.hint = hint; setText(initial); column.addView(this) }
        val value = edit("包名 / SSID / 蓝牙设备名 / 围栏别名 / 时间HH:mm")
        val edge = Spinner(this).apply { adapter = ArrayAdapter(this@PhoneRulesActivity, android.R.layout.simple_spinner_dropdown_item, listOf("接入/充电/进入/低于/亮屏", "断开/放电/离开/高于/息屏", "解锁")) }; column.addView(edge)
        val number = edit("电量百分比或围栏半径（米）", "20")
        val cooldown = edit("冷却秒数", "60")
        val instruction = edit("发送给助手的指令")
        val control = CheckBox(this).apply { text = "联动手机工具（须已启用同一助手控制）" }; column.addView(control)
        val summary = CheckBox(this).apply { text = "附带通知标题与摘要" }; column.addView(summary)
        Thread {
            val bots = runCatching { ScreenChats.ownBots(PersonalApi()) }.getOrElse { runOnUiThread { Toast.makeText(this, "先登录并连接网络", Toast.LENGTH_LONG).show() }; return@Thread }
            runOnUiThread {
                if (isFinishing) return@runOnUiThread
                val bot = Spinner(this).apply { adapter = ArrayAdapter(this@PhoneRulesActivity, android.R.layout.simple_spinner_dropdown_item, bots.map { it.getString("name") }) }; column.addView(bot)
                val dialog = AlertDialog.Builder(this).setTitle("新增手机规则").setView(ScrollView(this).apply { addView(column) }).setNegativeButton("取消", null).setPositiveButton("保存", null).show()
                dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                    runCatching {
                        require(bots.isNotEmpty() && instruction.text.isNotBlank())
                        val id = UUID.randomUUID().toString(); val kind = types[type.selectedItemPosition]; val first = edge.selectedItemPosition == 0
                        val selector = JSONObject().put("type", kind)
                        val text = value.text.toString().trim()
                        when (kind) {
                            "notification", "app_open" -> { require(text.matches(Regex("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z0-9_]+)+"))); selector.put("packageName", text) }
                            "charging" -> selector.put("charging", first)
                            "battery" -> { val percent = number.text.toString().toInt(); require(percent in 1..100); selector.put("percent", percent).put("direction", if(first) "below" else "above") }
                            "wifi", "bluetooth" -> { selector.put("connected", first); if(text.isNotEmpty()) selector.put(if(kind == "wifi") "ssid" else "deviceName", text) }
                            "headset" -> selector.put("plugged", first)
                            "display" -> selector.put("state", listOf("on", "off", "unlock")[edge.selectedItemPosition])
                            "timer" -> { java.time.LocalTime.parse(text); selector.put("time", text) }
                            "geofence" -> {
                                require(text.isNotBlank() && checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED)
                                val manager = getSystemService(LocationManager::class.java)
                                val location = manager.getProviders(true).mapNotNull { runCatching { manager.getLastKnownLocation(it) }.getOrNull() }.maxByOrNull { it.elapsedRealtimeNanos } ?: error("等待定位后重试")
                                val radius = number.text.toString().toDouble(); require(radius in 50.0..10000.0)
                                selector.put("ruleId", id).put("revision", 1).put("alias", text).put("latitude", location.latitude).put("longitude", location.longitude).put("radiusMeters", radius).put("entering", first)
                            }
                        }
                        val seconds = cooldown.text.toString().toLong(); require(seconds in 0..86400)
                        store.save(JSONObject().put("id", id).put("enabled", true).put("selector", selector).put("botId", bots[bot.selectedItemPosition].getString("id")).put("instruction", instruction.text.toString()).put("includeSummary", summary.isChecked).put("phoneControl", control.isChecked).put("cooldownMs", seconds*1000))
                        PhoneRuleService.engine?.refresh(); dialog.dismiss(); render()
                    }.onFailure { Toast.makeText(this, it.message ?: "检查必填项和事件参数", Toast.LENGTH_LONG).show() }
                }
            }
        }.start()
    }
    override fun onDestroy() { store.close(); super.onDestroy() }
}
