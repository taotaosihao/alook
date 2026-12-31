package ai.alook.android

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.net.Uri
import android.os.Bundle
import android.telephony.TelephonyManager
import android.text.InputType
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID

/** Prepares a call for the AI, holds the controls while it talks, and shows what came out. */
class OutboundCallPage : Activity() {
    companion object {
        internal const val BEGIN = "begin"
        private const val SHIZUKU_REQUEST = 1
        internal fun intent(context: Context, action: String? = null): Intent =
            Intent(context, OutboundCallPage::class.java).setAction(action).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var palette: AlookPalette
    private var number = ""
    private var draft = OutboundTask()
    private var shown: Any? = null
    private var status: TextView? = null
    private var talk: TextView? = null
    private var saving = false

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AlookLocale.wrap(newBase))
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        palette = alookPalette()
        scope.launch { OutboundCallService.call.collect(::render) }
        // Opened from the list of recent apps, the page gets its old order again. That is no tap of the owner.
        if (state == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) beginIfAsked()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        beginIfAsked()
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    /** From the notification. A page that is only created again does not start anything. */
    private fun beginIfAsked() {
        if (intent.action != BEGIN) return
        intent.action = null
        begin()
    }

    private fun begin() {
        if (askForShizuku()) return
        OutboundCallService.running?.begin()
    }

    /** True when the owner first has to allow Shizuku. */
    private fun askForShizuku(): Boolean {
        val reason = ShizukuDisplay.unavailableReason() ?: return false
        Toast.makeText(this, outboundReason(this, reason), Toast.LENGTH_LONG).show()
        if (reason == "shizuku_permission_denied") runCatching { ShizukuDisplay.requestPermission(SHIZUKU_REQUEST) }
        return true
    }

    private fun gap(bottom: Int = 12) = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(bottom) }

    private fun LinearLayout.text(value: String, muted: Boolean = true, size: Float? = null): TextView =
        AlookUi.bodyText(context, palette, value, muted).also {
            if (size != null) it.setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
            addView(it, gap())
        }

    private fun LinearLayout.button(label: String, style: String = "secondary", action: () -> Unit): TextView =
        AlookUi.button(context, palette, label, style, action).also { addView(it, gap(8)) }

    private fun LinearLayout.field(title: String, hint: String, value: String, lines: Int = 1, type: Int? = null, changed: (String) -> Unit): EditText {
        text(title, muted = false)
        return AlookUi.inputField(context, palette, hint, lines).also { input ->
            if (type != null) input.inputType = type
            input.contentDescription = title
            input.setText(value)
            input.addTextChangedListener(object : android.text.TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                override fun afterTextChanged(s: android.text.Editable?) = changed(s?.toString().orEmpty())
            })
            addView(input, gap())
        }
    }

    private fun LinearLayout.choices(labels: List<String>, chosen: Int, choose: (Int) -> Unit) {
        val row = LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL }
        val chips = mutableListOf<TextView>()
        labels.forEachIndexed { index, label ->
            val chip = AlookUi.chip(context, palette, label, active = index == chosen) {
                chips.forEachIndexed { at, one -> AlookUi.styleChip(one, palette, at == index) }
                choose(index)
            }
            chips += chip
            row.addView(chip, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { if (index < labels.lastIndex) marginEnd = dp(8) })
        }
        addView(row, gap())
    }

    private fun render(call: OutboundCall?) {
        // Lines and lights change often. Only a new stage builds the page anew.
        val stage = call?.copy(speaking = false, quiet = false, unheard = false, lines = emptyList())
        if (shown != (stage ?: Unit)) {
            shown = stage ?: Unit
            status = null
            talk = null
            when (call?.phase) {
                null -> form()
                OutboundPhase.WAITING -> waiting(call)
                OutboundPhase.CONNECTING, OutboundPhase.TALKING -> talking(call)
                OutboundPhase.SUMMING_UP, OutboundPhase.OVER -> result(call)
            }
        }
        if (call == null) return
        val now = when {
            call.phase == OutboundPhase.CONNECTING -> tr("AI 正在接入…", "The AI is joining…")
            call.paused -> tr("AI 已暂停，你可以直接说", "The AI is paused. You can talk")
            call.unheard -> tr("对方一直没有回应，可能听不到 AI。你可以直接问一句", "No answer. They may not hear the AI, so ask them yourself")
            call.quiet -> tr("听不到对方。如果开着通话录音，请先关掉", "No sound from the other side. If call recording is on, turn it off")
            call.speaking -> tr("AI 正在说", "The AI is speaking")
            else -> tr("正在听", "Listening")
        }
        // Read aloud only when it changes.
        status?.let { if (it.text.toString() != now) it.text = now }
        talk?.text = written(call.lines.takeLast(6))
            .ifBlank { tr("通话内容会显示在这里，不会保存。", "What is said shows up here and is not kept.") }
    }

    private fun written(lines: List<OutboundLine>) = lines.joinToString("\n\n") {
        val by = when (it.by) {
            OutboundSpeaker.THEM -> tr("对方", "Them")
            OutboundSpeaker.OWNER -> tr("我", "Me")
            OutboundSpeaker.AI -> "AI"
        }
        "$by${tr("：", ": ")}${it.text}"
    }

    private fun form() {
        val column = AlookUi.page(this, tr("代我打电话", "Call for me"), tr("你来拨号，AI 替你和对方说", "You place the call, the AI does the talking")) { finish() }
        val card = AlookUi.card(this, palette, paddingDp = 14)
        card.field(tr("电话号码", "Phone number"), tr("用微信、WhatsApp 等应用打就留空", "Leave empty to call in an app such as WhatsApp"), number, type = InputType.TYPE_CLASS_PHONE) { number = it }
        card.field(tr("要办的事", "What to ask"), tr("例如：问明天下午四点能不能修车，最晚几点到。只问，别预约。", "For example: Ask whether they can repair the car tomorrow at four. Only ask, do not book."), draft.goal, lines = 3) { draft = draft.copy(goal = it) }
        card.text(tr("通话语言", "Language"), muted = false)
        card.choices(listOf("中文", "English"), if (draft.english) 1 else 0) { draft = draft.copy(english = it == 1) }
        val facts = card.field(tr("可以告诉对方的信息", "What they may be told"), tr("可不填。没写的，AI 会说不知道", "Optional. The AI says it does not know the rest"), draft.facts, lines = 2) { draft = draft.copy(facts = it) }
        val note = AlookUi.bodyText(this, palette, tr("助手从记忆和你们的聊天里找，只查不改。找到的会填在上面，由你看过再打。", "It looks in its memory and your chat, and changes nothing. What it finds goes above, for you to check before the call."))
        lateinit var button: TextView
        button = card.button(tr("让助手帮我备资料", "Have my bot gather this")) { gather(facts, button, note) }
        card.addView(note, gap())
        column.addView(card)
        column.text(tr("对方同意并由你点「开始代聊」之后，通话声音（包括你说的话）才会发到云端。电话号码只留在这台手机上。AI 不能拨号、挂断或操作手机。",
            "The sound of the call, your voice included, goes online only after they agree and you tap “Let the AI talk”. The number stays on this phone. The AI cannot dial, hang up or use the phone."))
        column.button(tr("下一步", "Next"), "primary") { prepare() }
    }

    private fun gather(facts: EditText, button: TextView, note: TextView) {
        val task = draft
        if (task.goal.isBlank()) return Toast.makeText(this, tr("请先写要办的事", "Say what to ask first"), Toast.LENGTH_LONG).show()
        if (task.goal.trim().length > MAX_TASK_CHARS || task.facts.trim().length > MAX_TASK_CHARS) return Toast.makeText(this, tooLong(), Toast.LENGTH_LONG).show()
        AlookUi.styleButton(button, palette, "secondary", enabled = false)
        note.text = tr("助手正在找，最多一分半钟…", "Your bot is looking. This takes up to a minute and a half…")
        scope.launch {
            note.text = try {
                val (found, missing) = gathered(withContext(Dispatchers.IO) { lookUp(this@OutboundCallPage, task) })
                val (all, left) = withFacts(draft.facts, found)
                facts.setText(all)
                listOfNotNull(
                    if (found.isEmpty()) tr("没有找到用得上的资料。", "Nothing useful was found.") else tr("已填在上面，请看一遍，不想说的删掉。", "Added above. Check it, and delete what should not be told."),
                    if (left > 0) tr("有 $left 条放不下，没有填。", "$left did not fit and were left out.") else null,
                    if (missing.isNotEmpty()) tr("还缺：", "Still missing: ") + missing.joinToString(tr("；", "; ")) else null,
                ).joinToString("\n")
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                outboundReason(this@OutboundCallPage, error.message ?: "lookup_failed")
            }
            AlookUi.styleButton(button, palette, "secondary", enabled = true)
        }
    }

    private fun tooLong() = tr("每一栏最多 $MAX_TASK_CHARS 字", "At most $MAX_TASK_CHARS characters each")

    private fun prepare() {
        val dial = if (number.isBlank()) null else dialableNumber(number)?.takeUnless(::emergency)
        val problem = when {
            draft.goal.isBlank() -> tr("请写要办的事", "Say what to ask")
            draft.goal.trim().length > MAX_TASK_CHARS || draft.facts.trim().length > MAX_TASK_CHARS -> tooLong()
            number.isNotBlank() && dial == null -> tr("这个号码不能用，只支持普通电话号码", "Only plain phone numbers work here")
            else -> null
        }
        if (problem != null) return Toast.makeText(this, problem, Toast.LENGTH_LONG).show()
        if (askForShizuku()) return
        OutboundCallService.prepare(this, draft.copy(number = dial, goal = draft.goal.trim(), facts = draft.facts.trim()))
        if (dial != null) openDialer(dial)
    }

    private fun emergency(number: String) = runCatching { getSystemService(TelephonyManager::class.java).isEmergencyNumber(number) }.getOrDefault(false)

    /** Only fills the number in. The owner places the call. */
    private fun openDialer(number: String) {
        runCatching { startActivity(Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", number, null))) }
            .onFailure { Toast.makeText(this, tr("没有找到电话应用", "No phone app found"), Toast.LENGTH_LONG).show() }
    }

    private fun waiting(call: OutboundCall) {
        val column = AlookUi.page(this, tr("代我打电话", "Call for me"), call.task.goal) { finish() }
        call.reason?.let { column.text(outboundReason(this, it), muted = false).setTextColor(palette.danger) }
        if (!PhoneControlService.canNotify(this)) column.text(tr("Alook 的通知是关着的。代聊时只能回到这个页面接手。", "Notifications of Alook are off, so you can only take over on this page."), muted = false)
        val card = AlookUi.card(this, palette, paddingDp = 14)
        val dial = call.task.number
        card.text(if (dial != null) tr("1. 拨出 $dial，等对方接听", "1. Call $dial and wait for an answer")
            else tr("1. 在微信、WhatsApp 等应用里打给对方，接通后回到这里", "1. Call them in WhatsApp or another app, then come back here"), muted = false)
        card.text(tr("2. 对对方说：", "2. Say to them:"), muted = false)
        card.text("“${call.task.consent}”", muted = false, size = 17f)
        card.text(tr("3. 对方同意后，点「开始代聊」。对方不同意，就由你自己说。", "3. Once they agree, tap “Let the AI talk”. If they do not, talk yourself."), muted = false)
        column.addView(card)
        val busy = call.check?.running == true
        column.button(tr("开始代聊", "Let the AI talk"), "primary") { begin() }.also { AlookUi.styleButton(it, palette, "primary", enabled = !busy) }
        if (dial != null) column.button(tr("打开拨号页", "Open the dialer")) { openDialer(dial) }
        column.button(if (busy) tr("正在测试，请对方说句话…", "Testing. Ask them to say something…") else tr("测试通话声音", "Test the sound of the call")) {
            if (!askForShizuku()) OutboundCallService.running?.check()
        }.also { AlookUi.styleButton(it, palette, "secondary", enabled = !busy) }
        call.check?.takeUnless { it.running }?.let { column.addView(checkCard(it)) }
            ?: column.text(tr("第一次用，建议先打给自己的另一部手机测试：会往电话里放三声提示音，不联网。", "The first time, test with another phone of yours. It plays three beeps into the call and stays offline."))
        val group = AlookUi.groupCard(this, palette)
        withOwner(group, call)
        column.addView(group)
        column.button(tr("取消", "Cancel"), "ghost") { again(call) }
    }

    private fun withOwner(group: LinearLayout, call: OutboundCall) = AlookUi.addGroupRow(group, palette, AlookUi.toggleRow(this, palette, tr("AI 听得到我", "The AI hears me"),
        if (call.microphoneSilenced) tr("麦克风被系统静音了，AI 现在听不到你", "The system silenced the microphone. The AI cannot hear you now")
        else tr("你可以插话、补充，直接告诉 AI 怎么说，或说「查一下…」让助手去查。你的声音也会发到云端", "Cut in, tell the AI what to say, or say “look up…” to ask your bot. Your voice goes online too"), call.withOwner) { on, _ -> OutboundCallService.running?.withOwner(on) })

    private fun checkCard(check: OutboundCheck) = AlookUi.card(this, palette, paddingDp = 14).apply {
        text(if (check.heard) tr("✓ 收到了对方的声音", "✓ The other side was heard") else tr("✕ 没有收到对方的声音。请对方说话再测一次", "✕ Nothing was heard. Ask them to speak and test again"), muted = false)
        text(if (check.ownerHeard) tr("✓ 收到了你的声音", "✓ You were heard") else tr("✕ 没有收到你的声音。请你也说句话再测一次", "✕ You were not heard. Say something too and test again"), muted = false)
        text(if (check.echo) tr("✕ 提示音又传了回来，AI 可能会听到自己", "✕ The beeps came back, so the AI may hear itself") else tr("✓ 没有回声", "✓ No echo"), muted = false)
        text(tr("请问一下对方：听到三声提示音了吗？", "Ask them: did you hear three beeps?"), muted = false)
        text(if (check.overApp) tr("这是应用里的通话。代聊时你的声音由 Alook 混进去，可以随时关掉。", "This call runs in an app. Alook mixes your voice in, and you can turn that off.")
            else tr("这是 SIM 卡电话。你说话对方也听得到。想让对方只听到 AI，可在通话界面按静音再测一次，看提示音还在不在。", "This is a call over the SIM card, and they hear you too. To let them hear only the AI, mute the call and test again to see whether the beeps still arrive."))
    }

    private fun talking(call: OutboundCall) {
        val column = AlookUi.page(this, tr("AI 代聊中", "The AI is on the call"), call.task.goal, onBack = null)
        status = column.text("", muted = false, size = 20f).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        column.button(tr("我来接", "Take over"), "danger-solid") { OutboundCallService.running?.takeOver() }.minimumHeight = dp(72)
        volumeControlStream = if (call.overApp) AudioManager.STREAM_MUSIC else AudioManager.USE_DEFAULT_STREAM_TYPE
        if (call.phase != OutboundPhase.TALKING) return
        column.button(if (call.paused) tr("让 AI 继续", "Let the AI go on") else tr("AI 先停一下", "Pause the AI")) { OutboundCallService.running?.pause(!call.paused) }
        call.lookup?.let { column.addView(lookupCard(it)) }
        val group = AlookUi.groupCard(this, palette)
        withOwner(group, call)
        if (call.overApp) AlookUi.addGroupRow(group, palette, AlookUi.toggleRow(this, palette, tr("对方听得到我", "They hear me"),
            if (call.microphoneSilenced) tr("麦克风被系统静音了，对方现在听不到你", "The system silenced the microphone. They cannot hear you now")
            else tr("关掉后，你可以悄悄告诉 AI 怎么说", "Turn this off to tell the AI something in private"), call.microphone) { on, _ -> OutboundCallService.running?.microphone(on) })
        AlookUi.addGroupRow(group, palette, AlookUi.toggleRow(this, palette, tr("放出 AI 的声音", "Play the AI's voice"),
            if (call.overApp) tr("用媒体音量调大小", "Use the media volume") else tr("开免提时对方可能会听到两遍", "On the loudspeaker they may hear it twice"), call.aloud) { on, _ -> OutboundCallService.running?.aloud(on) })
        column.addView(group)
        val card = AlookUi.card(this, palette, paddingDp = 14)
        talk = card.text("", muted = false)
        column.addView(card)
    }

    private fun lookupCard(lookup: OutboundLookup) = AlookUi.card(this, palette, paddingDp = 14).apply {
        fun answer(tell: Boolean) { OutboundCallService.running?.answerLookup(tell) }
        text(tr("你让助手查：", "You asked your bot: ") + lookup.question)
        when {
            lookup.answer != null -> {
                text(lookup.answer, muted = false, size = 17f)
                button(tr("让 AI 告诉对方", "Let the AI tell them"), "primary") { answer(true) }
                button(tr("先不说", "Not now")) { answer(false) }
            }
            lookup.reason != null -> {
                text(outboundReason(context, lookup.reason), muted = false)
                button(tr("知道了", "OK")) { answer(false) }
            }
            else -> {
                text(tr("正在查，最多一分钟…", "Looking, for up to a minute…"), muted = false)
                button(tr("不查了", "Stop")) { answer(false) }
            }
        }
    }

    private fun result(call: OutboundCall) {
        val column = AlookUi.page(this, outboundReason(this, call.reason.orEmpty()), call.task.goal) { finish() }
        val report = call.report
        if (call.phase == OutboundPhase.SUMMING_UP) {
            column.text(tr("AI 已经离开通话，你可以直接说。正在整理结果…", "The AI has left the call, so you can talk. Summing up…"), muted = false)
            return
        }
        if (report == null) {
            column.text(tr("这次没有整理出结果。", "There is no result this time."), muted = false)
            if (call.lines.isNotEmpty()) column.addView(AlookUi.card(this, palette, paddingDp = 14).apply {
                text(written(call.lines), muted = false)
            })
        } else {
            column.text(tr("由 AI 整理，可能听错。重要的事请再核对。", "Summed up by AI, which may have misheard. Check what matters."))
            fun part(title: String, entries: List<Pair<String, String?>>) {
                if (entries.isEmpty()) return
                column.addView(AlookUi.sectionHeader(this, palette, title, topMarginDp = 4))
                val group = AlookUi.groupCard(this, palette)
                for ((line, detail) in entries) AlookUi.addGroupRow(group, palette, AlookUi.actionRow(this, palette, line, detail, showChevron = false))
                column.addView(group)
            }
            part(tr("已确认", "Confirmed"), report.confirmed.map { "${it.question}${tr("：", ": ")}${it.answer}" to tr("原话：“${it.quote}”", "In their words: “${it.quote}”") })
            part(tr("没有问到", "Not answered"), report.open.map { it to null })
            part(tr("等你决定", "For you to decide"), report.owner.map { it to null })
            column.button(tr("发给助手，存进聊天", "Send to my bot and keep it in the chat"), "primary") { save(call.task, report) }
        }
        column.text(tr("关闭后结果就没有了，除非已经存进聊天。", "The result is gone after closing, unless it is in the chat."))
        column.button(tr("关闭", "Close")) {
            OutboundCallService.running?.dismiss()
            finish()
        }
        column.button(tr("再打一通", "Another call"), "ghost") { again(call) }
    }

    private fun again(call: OutboundCall) {
        draft = call.task.copy(number = null, id = UUID.randomUUID().toString())
        number = call.task.number.orEmpty()
        OutboundCallService.running?.dismiss()
    }

    private fun save(task: OutboundTask, report: OutboundReport) {
        if (saving) return
        saving = true
        scope.launch {
            val sent = withContext(Dispatchers.IO) {
                runCatching {
                    val api = checkNotNull(PersonalApi().bindSession())
                    val bot = ScreenBotPreference.id(this@OutboundCallPage) ?: ScreenChats.ownBots(api).first().getString("id")
                    ScreenChats.send(api, bot, outboundReportText(AlookLocale.isChinese(this@OutboundCallPage), task, report))
                }.isSuccess
            }
            saving = false
            Toast.makeText(this@OutboundCallPage, if (sent) tr("已存进聊天", "Kept in the chat") else tr("没有确认发送，请到聊天里看一下", "Not confirmed. Check the chat"), Toast.LENGTH_LONG).show()
        }
    }
}
