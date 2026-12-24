package ai.alook.android

import java.util.Locale

internal enum class RuleTrigger(val type: String, val zh: String, val en: String) {
    NOTIFICATION("notification", "收到应用通知", "App notification"),
    APP("app_open", "打开应用", "App opened"),
    TIMER("timer", "每天定时", "Daily time"),
    CHARGING("charging", "充电状态", "Charging"),
    BATTERY("battery", "电量", "Battery level"),
    WIFI("wifi", "Wi-Fi", "Wi-Fi"),
    BLUETOOTH("bluetooth", "蓝牙", "Bluetooth"),
    HEADSET("headset", "有线或 USB 耳机", "Wired or USB headset"),
    DISPLAY("display", "屏幕", "Screen"),
    GEOFENCE("geofence", "到达或离开某地", "Arrive or leave a place");

    companion object { fun of(type: String) = entries.firstOrNull { it.type == type } }
}

internal enum class RuleProblem(val zh: String, val en: String) {
    APP("请选择应用", "Choose an app"),
    PERCENT("电量请填 1 到 100", "Battery level must be 1 to 100"),
    PLACE("请填写地点名称", "Name this place"),
    LOCATION("请先获取当前位置", "Get the current location first"),
    RADIUS("半径请填 50 到 10000 米", "Radius must be 50 to 10000 meters"),
    INSTRUCTION("请填写发给助手的指令（最多 8000 字）", "Enter an instruction for the bot (up to 8000 characters)"),
    BOT("请选择助手", "Choose a bot"),
    COOLDOWN("间隔请填 0 到 86400 秒", "The interval must be 0 to 86400 seconds"),
}

internal data class RulePlace(val latitude: Double, val longitude: Double)

/** Everything the editor can hold. Fields that the chosen trigger does not use are ignored. */
internal data class RuleForm(
    val trigger: RuleTrigger = RuleTrigger.NOTIFICATION,
    val app: String? = null,
    val option: Int = 0,
    val name: String = "",
    val percent: String = "20",
    val radius: String = "200",
    val place: RulePlace? = null,
    val hour: Int = 8,
    val minute: Int = 0,
    val instruction: String = "",
    val botId: String? = null,
    val cooldown: String = "60",
) {
    fun problem(): RuleProblem? = when {
        trigger in setOf(RuleTrigger.NOTIFICATION, RuleTrigger.APP) && app.isNullOrBlank() -> RuleProblem.APP
        trigger == RuleTrigger.BATTERY && percent.trim().toIntOrNull() !in 1..100 -> RuleProblem.PERCENT
        trigger == RuleTrigger.GEOFENCE && name.isBlank() -> RuleProblem.PLACE
        trigger == RuleTrigger.GEOFENCE && place == null -> RuleProblem.LOCATION
        trigger == RuleTrigger.GEOFENCE && radius.trim().toDoubleOrNull()?.let { it in 50.0..10000.0 } != true -> RuleProblem.RADIUS
        instruction.isBlank() || instruction.length > 8000 -> RuleProblem.INSTRUCTION
        botId.isNullOrBlank() -> RuleProblem.BOT
        cooldown.trim().toLongOrNull()?.let { it in 0L..86400L } != true -> RuleProblem.COOLDOWN
        else -> null
    }

    /** Only the keys the engine compares for this trigger. Call after [problem] returned null. */
    fun selector(ruleId: String, revision: Int): Map<String, Any> {
        val first = option == 0
        val fields: Map<String, Any> = when (trigger) {
            RuleTrigger.NOTIFICATION, RuleTrigger.APP -> mapOf("packageName" to app!!)
            RuleTrigger.TIMER -> mapOf("time" to ruleTime(hour, minute))
            RuleTrigger.CHARGING -> mapOf("charging" to first)
            RuleTrigger.BATTERY -> mapOf("percent" to percent.trim().toInt(), "direction" to if (first) "below" else "above")
            RuleTrigger.WIFI -> mapOf("connected" to first) + named("ssid")
            RuleTrigger.BLUETOOTH -> mapOf("connected" to first) + named("deviceName")
            RuleTrigger.HEADSET -> mapOf("plugged" to first)
            RuleTrigger.DISPLAY -> mapOf("state" to displayStates[option.coerceIn(displayStates.indices)])
            RuleTrigger.GEOFENCE -> mapOf(
                "ruleId" to ruleId, "revision" to revision, "alias" to name.trim(),
                "latitude" to place!!.latitude, "longitude" to place.longitude,
                "radiusMeters" to radius.trim().toDouble(), "entering" to first,
            )
        }
        return mapOf("type" to trigger.type) + fields
    }

    private fun named(key: String) = if (name.isBlank()) emptyMap() else mapOf(key to name.trim())

    companion object { val displayStates = listOf("on", "off", "unlock") }
}

/** The engine compares this text, so it must not depend on the digits of the phone's language. */
internal fun ruleTime(hour: Int, minute: Int): String = String.format(Locale.ROOT, "%02d:%02d", hour, minute)

/**
 * Minutes of the day to check since the last tick. Doze can delay a tick or its alarm by several
 * minutes, so at most [limit] minutes are caught up. The store drops a minute that already ran that day.
 */
internal fun ruleMinutes(last: Int, now: Int, limit: Int = 30): List<Int> {
    val gap = Math.floorMod(now - last, 1440)
    return (minOf(gap, limit) - 1 downTo 0).map { Math.floorMod(now - it, 1440) }
}

/** Minutes from [now] to the next of [times], both as minutes of the day. A time equal to now means tomorrow. */
internal fun minutesUntilNext(times: Collection<Int>, now: Int): Int? =
    times.minOfOrNull { Math.floorMod(it - now - 1, 1440) + 1 }
