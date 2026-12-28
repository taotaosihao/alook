package ai.alook.android

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONArray
import org.json.JSONObject

internal data class PhoneStep(val text: String, val state: State) {
    enum class State { RUNNING, ASKING, DONE, FAILED }
    val open get() = state == State.RUNNING || state == State.ASKING
}

/** The last steps of bots on the screen, for the owner to follow. Kept in memory only. */
internal object PhoneSteps {
    private const val KEPT = 20
    private val steps = MutableStateFlow<List<PhoneStep>>(emptyList())
    val current: StateFlow<List<PhoneStep>> = steps
    @Volatile private var changedAt = 0L

    /** How long ago a bot last did something. Zero while it does. */
    fun idleMs(): Long = when {
        steps.value.isEmpty() -> Long.MAX_VALUE
        steps.value.last().open -> 0
        else -> now() - changedAt
    }

    private fun now() = System.nanoTime() / 1_000_000

    fun begin(text: String, asking: Boolean = false) {
        val before = steps.value.let { if (it.lastOrNull()?.open == true) it.dropLast(1) else it }
        steps.value = (before + PhoneStep(text, if (asking) PhoneStep.State.ASKING else PhoneStep.State.RUNNING)).takeLast(KEPT)
    }

    fun finish(failed: Boolean) {
        val last = steps.value.lastOrNull()?.takeIf(PhoneStep::open) ?: return
        steps.value = steps.value.dropLast(1) + last.copy(state = if (failed) PhoneStep.State.FAILED else PhoneStep.State.DONE)
        changedAt = now()
    }

    fun clear() { steps.value = emptyList() }

    fun json(count: Int) = JSONArray(steps.value.takeLast(count).map {
        JSONObject().put("text", it.text).put("state", it.state.name.lowercase())
    })
}

private fun short(text: String): String {
    val line = text.replace(Regex("\\s+"), " ").trim()
    return if (line.length > 40) line.take(39) + "…" else line
}

internal fun PhoneStep.line(context: Context): String = when (state) {
    PhoneStep.State.RUNNING -> context.tr("正在：$text", "Now: $text")
    PhoneStep.State.ASKING -> context.tr("等你确认：$text", "Waiting for you: $text")
    PhoneStep.State.FAILED -> context.tr("没有成功：$text", "Did not work: $text")
    PhoneStep.State.DONE -> text
}

/** Says in plain words what a tool does. Null for tools that only look. */
internal fun phoneStepText(chinese: Boolean, tool: String, name: String, value: String): String? {
    fun say(zh: String, en: String) = if (chinese) zh else en
    val on = short(name).ifEmpty { say("没有名称的位置", "an unnamed spot") }
    val what = short(value)
    return when (tool) {
        "app_start" -> say("打开「$on」", "Open “$on”")
        "click", "tap_point" -> say("点击「$on」", "Press “$on”")
        "input" -> if (name.isBlank()) say("输入「$what」", "Type “$what”") else say("在「$on」输入「$what」", "Type “$what” in “$on”")
        "scroll" -> if (value == "backward") say("往前翻", "Scroll back") else say("往后翻", "Scroll on")
        "swipe" -> say("滑动屏幕", "Swipe")
        "screen_set_wheel" -> say("选择「$what」", "Choose “$what”")
        "app_open_link" -> say("打开链接", "Open a link")
        "app_send_intent" -> say("打开系统页面", "Open a system page")
        "share_to_app" -> say("分享到应用", "Share to an app")
        "back", "screen_key" -> when (value) {
            "back" -> say("按返回键", "Press Back")
            "home" -> say("回到桌面", "Press Home")
            "recents" -> say("打开最近任务", "Open recent apps")
            "enter" -> say("按回车键", "Press Enter")
            "search" -> say("按搜索键", "Press Search")
            "delete" -> say("按删除键", "Press Delete")
            else -> say("按「$what」键", "Press $what")
        }
        else -> null
    }
}
