package ai.alook.android

import android.app.Application
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import org.json.JSONObject
import org.json.JSONArray
import java.time.LocalTime
import java.time.LocalDate
import java.util.concurrent.Executors

internal fun phoneRuleMatches(selector: JSONObject, event: JSONObject): Boolean {
    if (selector.optString("type") != event.optString("type")) return false
    val ignored = setOf("latitude", "longitude", "radiusMeters", "alias", "summary")
    return selector.keys().asSequence().filter { it !in ignored }.all { key ->
        selector.isNull(key) || selector.opt(key).toString() == event.opt(key).toString()
    }
}

internal class PhoneRuleEngine(private val app: Application, private val timersChanged: (Boolean) -> Unit) {
    val store = PhoneRuleStore(app)
    private val executor = Executors.newSingleThreadExecutor()
    private val events = PhoneEvents(app, ::event)
    @Volatile private var closed = false
    private var lastMinute = LocalTime.now().let { it.hour * 60 + it.minute }
    fun refresh() {
        val rules = store.rules(true)
        val selectors = rules.map { it.getJSONObject("selector") }
        timersChanged(selectors.any { it.optString("type") == "timer" })
        events.update(JSONObject().put("notificationPackages", JSONArray(selectors.filter { it.optString("type") == "notification" }.map { it.getString("packageName") }))
            .put("charging", JSONArray(selectors.filter { it.optString("type") == "charging" }.map { it.getBoolean("charging") }))
            .put("events", JSONArray(selectors.filter { it.optString("type") !in setOf("notification", "charging", "timer") })))
    }
    fun tick() {
        val now = LocalTime.now(); val minute = now.hour*60+now.minute
        if (minute == lastMinute) return
        lastMinute = minute
        event(JSONObject().put("type", "timer").put("time", "%02d:%02d".format(now.hour, now.minute)).put("id", "timer:${LocalDate.now()}:$minute"))
    }
    private fun online(): Boolean {
        val network = app.getSystemService(ConnectivityManager::class.java)
        return network.getNetworkCapabilities(network.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
    }
    fun event(event: JSONObject) {
        if (closed || !online()) return
        val text = event.optString("text")
        if (text.startsWith("[Alook") || text.startsWith("Alook 手机")) return
        executor.execute {
            if (closed || !online()) return@execute
            for (rule in store.rules(true)) {
                if (!phoneRuleMatches(rule.getJSONObject("selector"), event)) continue
                if (closed) break
                if (!store.claim(rule, event.getString("id"), System.currentTimeMillis())) continue
                val selector = rule.getJSONObject("selector")
                val summary = if (rule.optBoolean("includeSummary")) listOf(event.optString("title"), event.optString("text")).filter { it.isNotBlank() }.joinToString("\n").take(4000) else ""
                val description = selector.optString("alias").ifBlank { selector.getString("type") }
                runCatching {
                    val control = rule.optBoolean("phoneControl")
                    if (control) check(LocalControl.connected?.isListeningToBot(rule.getString("botId")) == true) { "对应助手手机控制未启用" }
                    val prefix = if (control) "[手机任务] [Alook 手机规则]" else "[Alook 手机规则]"
                    ScreenChats.send(PersonalApi(), rule.getString("botId"), "$prefix $description\n${rule.getString("instruction")}\n$summary")
                }
                    .onSuccess { if (!closed) store.log(rule.getString("id"), "已发送至助手") }
                    .onFailure { if (!closed) store.log(rule.getString("id"), "发送未确认，本事件不补发") }
            }
        }
    }
    fun close() { closed = true; events.close(); executor.execute { store.close() }; executor.shutdown() }
}
