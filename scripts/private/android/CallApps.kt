package ai.alook.android

import android.content.Context
import android.media.AudioManager
import androidx.core.content.edit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/** What the owner is used to on calls in one app. It stays on this phone, and takes effect only when the owner says so. */
internal data class CallApp(
    val app: String,
    val on: Boolean = true,
    /** The AI talks with the other person. Otherwise it only listens and writes to the owner. */
    val talks: Boolean = false,
    val looks: Boolean = true,
    val english: Boolean = false,
    /** What to do when it talks, or what to look out for when it listens. */
    val goal: String = "",
    val facts: String = "",
    val rules: String = "",
    /** Recorded from the moment the owner says that the other person agreed. */
    val tape: CallTape = CallTape.NONE,
) {
    fun toJson(): JSONObject = JSONObject().put("app", app).put("on", on).put("mode", if (talks) "talk" else "listen").put("look", looks)
        .put("language", if (english) "en" else "zh").put("goal", goal).put("facts", facts).put("rules", rules)
        .put("record", tape.code)

    /** What is left out stays as it is. */
    fun changed(json: JSONObject): CallApp {
        fun text(name: String, old: String) = json.optString(name, old).trim().also { require(it.length <= MAX_TASK_CHARS) { "invalid_arguments" } }
        fun choice(name: String, yes: String, no: String, old: Boolean) = when (json.optString(name)) {
            "" -> old
            yes -> true
            no -> false
            else -> throw IllegalArgumentException("invalid_arguments")
        }
        return copy(
            on = json.optBoolean("on", on), talks = choice("mode", "talk", "listen", talks), looks = json.optBoolean("look", looks),
            english = choice("language", "en", "zh", english), goal = text("goal", goal), facts = text("facts", facts), rules = text("rules", rules),
            tape = json.optString("record").ifEmpty { null }?.let(CallTape::of) ?: tape,
        )
    }

    /** Without a goal the AI cannot talk, but it can always listen. */
    fun task(): OutboundTask = OutboundTask(
        app = app, listen = !talks, look = looks && !talks, english = english, facts = facts, rules = rules, tape = tape,
        goal = goal.ifBlank { if (talks) "" else watchFor(!english) },
    )
}

internal fun watchFor(chinese: Boolean) = if (chinese) "听到或看到价格、日期、型号、地址，或者前后说法不一致时提醒我"
    else "Tell me about prices, dates, models and addresses that come up, and when something does not fit together"

/** One look at all settings, for the owner to decide on. */
internal fun callAppText(chinese: Boolean, settings: CallApp): String {
    fun say(zh: String, en: String) = if (chinese) zh else en
    return listOfNotNull(
        listOfNotNull(
            if (settings.talks) say("AI 代聊", "The AI talks") else if (settings.looks) say("AI 旁听并看画面", "The AI listens and looks") else say("AI 旁听", "The AI listens"),
            if (settings.english) "English" else "中文",
            when (settings.tape) {
                CallTape.NONE -> null
                CallTape.SOUND -> say("自动录音", "Records the sound")
                CallTape.SCREEN -> say("自动录音录屏", "Records sound and screen")
            },
            if (settings.on) null else say("不提示", "No prompt"),
        ).joinToString(" · "),
        (if (settings.talks) say("要办的事：", "Task: ") else say("留意：", "Looks out for: ")) + settings.goal.ifBlank { if (settings.talks) say("还没写", "not written yet") else watchFor(chinese) },
        settings.facts.takeIf { it.isNotBlank() }?.let { say("可以告诉对方：", "May be told: ") + it },
        settings.rules.takeIf { it.isNotBlank() }?.let { say("规则：", "Rules: ") + it },
    ).joinToString("\n")
}

/** The app whose call is in front. A call over the SIM card belongs to the phone app, whose call screen may be an app of its own. */
internal fun callAppInFront(front: String?, mode: Int, phoneApp: String?): String? = when (mode) {
    AudioManager.MODE_IN_COMMUNICATION -> front
    AudioManager.MODE_IN_CALL -> phoneApp?.takeIf { front == it || front?.contains("incallui") == true }
    else -> null
}

internal object CallApps {
    private val name = Regex("[A-Za-z0-9_]+(\\.[A-Za-z0-9_]+)+")

    private fun prefs(context: Context) = context.getSharedPreferences("call_apps", Context.MODE_PRIVATE)

    internal fun read(text: String): List<CallApp> = JSONArray(text).let { list -> (0 until list.length()).map { list.getJSONObject(it) } }.map { CallApp(it.getString("app")).changed(it) }

    internal fun write(apps: List<CallApp>): String = JSONArray(apps.map { it.toJson() }).toString()

    fun all(context: Context): List<CallApp> = prefs(context).getString("apps", null)?.let { runCatching { read(it) }.getOrNull() }.orEmpty()

    fun find(context: Context, app: String): CallApp? = all(context).firstOrNull { it.app == app }

    @Synchronized
    fun save(context: Context, settings: CallApp) {
        val all = all(context)
        val next = if (all.any { it.app == settings.app }) all.map { if (it.app == settings.app) settings else it } else all + settings
        prefs(context).edit { putString("apps", write(next)) }
    }

    /** What the owner chose last for a call that belongs to no app. */
    fun orderTape(context: Context): CallTape = runCatching { CallTape.of(prefs(context).getString("order_tape", null).orEmpty()) }.getOrDefault(CallTape.NONE)

    fun orderTape(context: Context, tape: CallTape) = prefs(context).edit { putString("order_tape", tape.code) }

    @Synchronized
    fun remove(context: Context, app: String) = prefs(context).edit { putString("apps", write(all(context).filter { it.app != app })) }

    /** A bot reads the settings, or proposes others. The owner decides on this phone. */
    internal suspend fun call(service: LocalControl, tool: String, args: JSONObject): JSONObject {
        if (tool == "call_apps") return JSONObject().put("apps", JSONArray(all(service).map { it.toJson().put("name", service.ruleAppName(it.app)) }))
        val app = args.getString("app")
        require(app.matches(name) && runCatching { service.packageManager.getApplicationInfo(app, 0) }.isSuccess) { "app_not_installed" }
        val old = find(service, app)
        val next = (old ?: CallApp(app)).changed(args)
        if (next == old) return JSONObject().put("saved", true)
        val title = service.tr("更改「${service.ruleAppName(app)}」的通话默认设置？", "Change the call settings for ${service.ruleAppName(app)}?")
        if (!confirmPhoneAction(service, title, callAppText(AlookLocale.isChinese(service), next))) return JSONObject().put("error", "cancelled")
        if (find(service, app) != old) return JSONObject().put("error", "settings_changed")
        save(service, next)
        return JSONObject().put("saved", true)
    }
}

/** Where a bot keeps what it has learned about calls in an app. */
internal fun callExperience(app: String) = "experiences/calls-$app.md"

/** What the bot proposes for one app. */
internal data class CallProposal(val settings: CallApp, val why: String)

/** What the bot reads in the chat. It answers with one message for each app, because its messages have to be short. */
internal fun setupText(chinese: Boolean, apps: List<Pair<CallApp, String>>, mark: String): String {
    fun say(zh: String, en: String) = if (chinese) zh else en
    return listOf(
        say("📞 请帮我配好手机上的「通话助手」。我在下面这些应用里通话时，手机会提示我打开 AI，点一下就按默认设置开始。每个应用的默认设置和规则请你来定。",
            "📞 Please set up the call assistant on my phone. During a call in one of these apps the phone offers to bring in an AI, and one tap starts it with the defaults. Please work out the defaults and rules for each app."),
        say("应用和现在的设置：", "Apps and their present settings:") + "\n" + apps.joinToString("\n") { (settings, name) -> "- $name ${settings.toJson()}" },
        say("先看你的记忆、我们的聊天、笔记和 experiences/ 里的通话经验，弄清我在每个应用里和谁通话、说什么语言、办什么事。只看，不要联系别人。",
            "First look through your memory, our chat, the notes and what experiences/ holds about calls: whom I call in each app, in which language, and what for. Only look, and contact nobody."),
        say("每个应用做两件事：\n1. 把这类通话怎么办写进 ${callExperience("<app>")}，已有就更新：常见的事、我的习惯、要留意什么、不能答应什么。我和联系人的长期情况写进你的记忆。\n2. 单独发一条消息，第一行只写“$mark”，下面一个 JSON，整条不超过 900 字节：",
            "Do two things for each app:\n1. Write down how such calls go in ${callExperience("<app>")}, or update it: what they are usually about, my habits, what to look out for, and what must not be promised. Lasting facts about me and my contacts belong in your memory.\n2. Send one message of its own. Its first line is only “$mark”, followed by one JSON object, at most 900 bytes in all:") +
            "\n{\"app\":\"…\",\"mode\":\"listen\",\"look\":true,\"language\":\"zh\",\"goal\":\"…\",\"facts\":\"…\",\"rules\":\"…\",\"why\":\"…\"}",
        say("mode：listen 是 AI 只旁听、看画面、给我提示；talk 是 AI 替我和对方说。拿不准就用 listen。language：zh 或 en。goal：旁听时留意什么，代聊时要办什么。facts：可以告诉对方的。rules：我的习惯和底线，比如超过多少钱先问我。why：一句话说明依据。没有依据的留空，不要编。密码、证件号、银行卡号、病情和别人的隐私不要写。",
            "mode: with listen the AI only hears and sees the call and gives me hints; with talk it speaks with the other person for me. When in doubt, use listen. language: zh or en. goal: what to look out for, or what to do when it talks. facts: what they may be told. rules: my habits and limits, such as asking me first above a certain price. why: one sentence on what this is based on. Leave out what you have no grounds for. No passwords, identity or card numbers, health, or what is private to others."),
        say("全部发完后再发一条“$mark 好了”。设置要我在手机上点了才生效。", "After the last one, send “$mark 好了”. Nothing takes effect until I tap it on the phone."),
    ).joinToString("\n\n")
}

/** What the bot has proposed so far, and whether that is all. */
internal fun setupAnswer(lines: List<ScreenLine>, after: Long, mark: String, current: List<CallApp>): Pair<List<CallProposal>, Boolean> {
    val answers = lines.filter { it.seq > after && it.speaker == ScreenSpeaker.BOT && it.text.startsWith(mark) }.map { it.text.removePrefix(mark).trim() }
    val proposals = answers.mapNotNull { text ->
        runCatching {
            val json = JSONObject(text.substring(text.indexOf('{'), text.lastIndexOf('}') + 1))
            // Whether to offer this at all, and whether to record, are the owner's own switches.
            json.remove("on")
            json.remove("record")
            CallProposal(current.first { it.app == json.getString("app") }.changed(json), json.optString("why").trim().take(200))
        }.getOrNull()
    }.associateBy { it.settings.app }.values.toList()
    return proposals to (proposals.size == current.size || answers.any { it.startsWith("好了") })
}

internal data class CallSetup(val running: Boolean, val proposals: List<CallProposal> = emptyList(), val reason: String? = null)

/** Lets the bot work out the settings. It goes on while the owner is elsewhere. */
internal object CallSetups {
    private const val WAIT_MS = 10 * 60_000L
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val state = MutableStateFlow<CallSetup?>(null)
    val current: StateFlow<CallSetup?> = state

    fun ask(context: Context) {
        val app = context.applicationContext
        val apps = CallApps.all(app)
        if (state.value?.running == true || apps.isEmpty()) return
        state.value = CallSetup(running = true)
        scope.launch {
            var found = emptyList<CallProposal>()
            val reason = try {
                val mark = chatMark()
                askInChat(app, setupText(AlookLocale.isChinese(context), apps.map { it to app.ruleAppName(it.app) }, mark), WAIT_MS) { lines, sent ->
                    val (proposals, done) = setupAnswer(lines, sent, mark, apps)
                    found = found.filter { old -> proposals.none { it.settings.app == old.settings.app } } + proposals
                    if (done || found.size == apps.size) found else null
                }
                null
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                error.message ?: "errand_failed"
            }
            state.value = CallSetup(running = false, proposals = found, reason = if (found.isEmpty()) reason ?: "setup_nothing" else null)
        }
    }

    fun answer(context: Context, proposal: CallProposal, take: Boolean) {
        // The owner may have changed the switch or removed the app meanwhile.
        if (take) CallApps.find(context, proposal.settings.app)?.let { CallApps.save(context, proposal.settings.copy(on = it.on, tape = it.tape)) }
        val left = state.value?.proposals.orEmpty() - proposal
        state.value = if (left.isEmpty()) null else state.value?.copy(proposals = left)
    }
}
