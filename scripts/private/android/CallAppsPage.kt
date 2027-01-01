package ai.alook.android

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.text.Editable
import android.text.TextWatcher
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/** The apps in which the phone offers the AI during a call, and what the owner is used to in each of them. */
class CallAppsPage : Activity() {
    companion object {
        private const val APP = "app"
        internal fun intent(context: Context, app: String? = null): Intent =
            Intent(context, CallAppsPage::class.java).putExtra(APP, app).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var palette: AlookPalette
    /** Null while the list is shown. */
    private var editing: CallApp? = null

    override fun attachBaseContext(newBase: Context) = super.attachBaseContext(AlookLocale.wrap(newBase))

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        palette = alookPalette()
        editing = named(intent)
        scope.launch { CallSetups.current.collect { if (editing == null) list() } }
        editing?.let(::edit)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        named(intent)?.let(::edit)
    }

    private fun named(intent: Intent) = intent.getStringExtra(APP)?.let { CallApps.find(this, it) }

    override fun onResume() {
        super.onResume()
        // The owner may come back from the system settings.
        if (editing == null) list()
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        @Suppress("DEPRECATION")
        if (editing == null) super.onBackPressed() else list()
    }

    private fun gap(bottom: Int = 12) = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(bottom) }

    private fun LinearLayout.text(value: String, muted: Boolean = true) = addView(AlookUi.bodyText(context, palette, value, muted), gap())

    private fun LinearLayout.button(label: String, style: String = "secondary", action: () -> Unit) = addView(AlookUi.button(context, palette, label, style, action), gap(8))

    private fun list() {
        editing = null
        val chinese = AlookLocale.isChinese(this)
        val apps = CallApps.all(this)
        val setup = CallSetups.current.value
        val column = AlookUi.page(this, tr("通话时提示我", "Offer the AI on calls"), tr("在这些应用里通话时，屏幕上会问你要不要打开 AI", "During a call in one of these apps the phone asks whether to bring in the AI")) { finish() }
        if (LocalControl.connected == null) {
            column.text(tr("需要先打开 Alook 的无障碍服务，才能知道哪个应用在前台。", "Turn on the accessibility service of Alook first. It tells which app is in front."), muted = false)
            column.button(tr("去打开", "Turn it on"), "primary") { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
        }
        for (proposal in setup?.proposals.orEmpty()) column.addView(AlookUi.card(this, palette, paddingDp = 14).apply {
            text(tr("助手给「${ruleAppName(proposal.settings.app)}」的建议", "Your bot suggests for ${ruleAppName(proposal.settings.app)}"), muted = false)
            text(callAppText(chinese, proposal.settings), muted = false)
            if (proposal.why.isNotBlank()) text(proposal.why)
            button(tr("用这套", "Use this"), "primary") { CallSetups.answer(context, proposal, take = true) }
            button(tr("不要", "No")) { CallSetups.answer(context, proposal, take = false) }
        })
        if (apps.isNotEmpty()) {
            val group = AlookUi.groupCard(this, palette)
            for (one in apps) AlookUi.addGroupRow(group, palette, AlookUi.actionRow(this, palette, ruleAppName(one.app), callAppText(chinese, one).lineSequence().take(2).joinToString("\n")) { edit(one) })
            column.addView(group)
        }
        column.button(tr("添加应用", "Add an app"), if (apps.isEmpty()) "primary" else "secondary") {
            chooseApp(this, palette) { chosen -> edit(CallApps.find(this, chosen) ?: CallApp(chosen, english = !chinese)) }
        }
        if (apps.isEmpty()) return column.text(tr("例如 WhatsApp 或微信。要管普通电话，就选手机自带的「电话」。只是打开应用聊天时不会提示。", "Such as WhatsApp. For ordinary calls choose the phone app. Nothing is offered while you only chat."))
        if (setup?.running == true) return column.text(tr("助手正在看你的记忆和聊天，最多等十分钟。你可以先离开，进展看聊天。", "Your bot is going through its memory and your chat, for up to ten minutes. You may leave. Your chat shows how it goes."), muted = false)
        column.button(tr("让助手帮我配好", "Let my bot set this up"), "primary") { CallSetups.ask(this) }
        setup?.reason?.let { column.text(outboundReason(this, it), muted = false) }
        column.text(tr("助手按你的记忆、聊天和以前的通话来定默认设置和规则，并记下每个应用的通话该怎么办。你点「用这套」才生效。以后也可以直接在聊天里说，比如“WhatsApp 都用英文”。",
            "Your bot works out defaults and rules from its memory, your chat and earlier calls, and writes down how calls in each app go best. Nothing takes effect until you tap “Use this”. Later you can also say it in the chat, such as “always English on WhatsApp”."))
    }

    private fun edit(from: CallApp) {
        var draft = from
        editing = from
        val column = AlookUi.page(this, ruleAppName(from.app), tr("通话时的默认设置", "Defaults for calls")) { list() }
        val card = AlookUi.card(this, palette, paddingDp = 14)
        fun choices(title: String, labels: List<String>, chosen: Int, choose: (Int) -> Unit) {
            card.text(title, muted = false)
            val chips = mutableListOf<TextView>()
            val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            labels.forEachIndexed { index, label ->
                chips += AlookUi.chip(this, palette, label, active = index == chosen) {
                    chips.forEachIndexed { at, one -> AlookUi.styleChip(one, palette, at == index) }
                    choose(index)
                }
                row.addView(chips.last(), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { if (index < labels.lastIndex) marginEnd = dp(8) })
            }
            card.addView(row, gap())
        }
        fun field(title: String, hint: String, value: String, changed: (String) -> Unit) {
            card.text(title, muted = false)
            card.addView(AlookUi.inputField(this, palette, hint, 2).apply {
                contentDescription = title
                setText(value)
                addTextChangedListener(object : TextWatcher {
                    override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                    override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                    override fun afterTextChanged(s: Editable?) = changed(s?.toString().orEmpty())
                })
            }, gap())
        }
        choices(tr("AI 做什么", "What the AI does"), listOf(tr("旁听，只提示我", "Listen and tell me"), tr("替我和对方说", "Talk for me")), if (draft.talks) 1 else 0) { draft = draft.copy(talks = it == 1) }
        choices(tr("通话语言", "Language"), listOf("中文", "English"), if (draft.english) 1 else 0) { draft = draft.copy(english = it == 1) }
        field(tr("旁听时留意什么，或代聊时要办什么", "What to look out for, or what to do"), watchFor(AlookLocale.isChinese(this)), draft.goal) { draft = draft.copy(goal = it) }
        field(tr("我的规则", "My rules"), tr("例如：超过 100 欧先问我；不答应当天上门", "For example: ask me first above 100 euros; never agree to a visit on the same day"), draft.rules) { draft = draft.copy(rules = it) }
        field(tr("代聊时可以告诉对方的", "What they may be told when the AI talks"), tr("可不填。没写的，AI 会说不知道", "Optional. The AI says it does not know the rest"), draft.facts) { draft = draft.copy(facts = it) }
        choices(tr("自动录制", "Record automatically"), tapeChoices(this), draft.tape.ordinal) { draft = draft.copy(tape = CallTape.entries[it]) }
        card.text(tapeNote(this))
        column.addView(card)
        val group = AlookUi.groupCard(this, palette)
        AlookUi.addGroupRow(group, palette, AlookUi.toggleRow(this, palette, tr("旁听时看画面", "Look at the call"), tr("每 3 秒看一次这个应用的窗口，画面有变化才发到云端。屏幕上别的内容不会发", "Looks at the window of this app every 3 seconds and sends it online when it has changed. Nothing else on the screen is sent"), draft.looks) { on, _ -> draft = draft.copy(looks = on) })
        AlookUi.addGroupRow(group, palette, AlookUi.toggleRow(this, palette, tr("通话时提示我", "Offer it on calls"), null, draft.on) { on, _ -> draft = draft.copy(on = on) })
        column.addView(group)
        column.button(tr("保存", "Save"), "primary") {
            if (listOf(draft.goal, draft.rules, draft.facts).any { it.trim().length > MAX_TASK_CHARS }) return@button Toast.makeText(this, tr("每一栏最多 $MAX_TASK_CHARS 字", "At most $MAX_TASK_CHARS characters each"), Toast.LENGTH_LONG).show()
            CallApps.save(this, draft.copy(goal = draft.goal.trim(), rules = draft.rules.trim(), facts = draft.facts.trim()))
            list()
        }
        if (CallApps.find(this, from.app) != null) column.button(tr("移除", "Remove"), "ghost") {
            CallApps.remove(this, from.app)
            list()
        }
    }
}

/** In the order of `CallTape`. */
internal fun tapeChoices(context: Context) = with(context) { listOf(tr("不录", "Off"), tr("录音", "Sound"), tr("录音录屏", "With screen")) }

internal fun tapeNote(context: Context) = context.tr("对方同意、你点「开始」后自动录到通话结束。只存在这台手机上，不上传。录屏会录下整个屏幕，包括弹出的通知。",
    "Starts by itself once they agree and you tap “start”, and ends with the call. It stays on this phone and is not uploaded. With the screen, everything on it is recorded, notifications included.")
