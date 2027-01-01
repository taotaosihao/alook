package ai.alook.android

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.media.AudioManager
import android.net.Uri
import android.os.Bundle
import android.telephony.TelephonyManager
import android.text.InputType
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.ImageView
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
import org.json.JSONArray

/** Prepares a call for the AI, holds the controls while it talks, and shows what came out. */
class OutboundCallPage : Activity() {
    companion object {
        internal const val BEGIN = "begin"
        private const val SHIZUKU_REQUEST = 1
        private const val APP = "app"
        /** The strip on top of the call would only be in the way here. */
        internal var visible = false
            private set
        /** With `app` the page starts from what the owner is used to there. */
        internal fun intent(context: Context, action: String? = null, app: String? = null): Intent =
            Intent(context, OutboundCallPage::class.java).setAction(action).putExtra(APP, app).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var palette: AlookPalette
    private var number = ""
    private var draft = OutboundTask()
    /** The owner writes down what a call is about. */
    private var preparing = false
    private var shown: Any? = null
    private var status: TextView? = null
    private var talk: TextView? = null
    private var saving = false
    /** Not sent yet, so it outlives a page that is built anew. */
    private var question = ""
    private var wish = ""

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AlookLocale.wrap(newBase))
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        palette = alookPalette()
        if (!draftFor(intent)) draft = draft.copy(tape = CallApps.orderTape(this))
        scope.launch { OutboundCallService.call.collect(::render) }
        scope.launch {
            // The file is ready a little after the call, or the recording goes on without the AI.
            OutboundCallService.tape.collect {
                val call = OutboundCallService.call.value ?: return@collect
                shown = null
                render(call)
            }
        }
        // Opened from the list of recent apps, the page gets its old order again. That is no tap of the owner.
        if (state == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) beginIfAsked()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (draftFor(intent) && OutboundCallService.call.value == null) form()
        beginIfAsked()
    }

    override fun onResume() {
        super.onResume()
        visible = true
        // The apps may have been changed on the other page.
        if (shown == Unit && !preparing) home()
    }

    override fun onPause() {
        visible = false
        super.onPause()
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        @Suppress("DEPRECATION")
        if (preparing && OutboundCallService.call.value == null) leaveOrder() else super.onBackPressed()
    }

    private fun draftFor(intent: Intent): Boolean {
        draft = intent.getStringExtra(APP)?.let { CallApps.find(this, it) }?.task() ?: return false
        preparing = true
        return true
    }

    /** From the notification. A page that is only created again does not start anything. */
    private fun beginIfAsked() {
        if (intent.action != BEGIN) return
        intent.action = null
        begin()
    }

    private fun begin() {
        if (askForShizuku()) return
        // Offered on the strip, but not started yet.
        OutboundCallService.running?.begin() ?: OutboundCallService.call.value?.let { OutboundCallService.start(this, it.task) }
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
        val stage = call?.copy(speaking = false, quiet = false, unheard = false, sees = false, lines = emptyList())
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
            call.paused && call.task.listen -> tr("AI 已暂停，听不到也看不到", "The AI is paused. It neither hears nor sees")
            call.paused -> tr("AI 已暂停，你可以直接说", "The AI is paused. You can talk")
            call.unheard -> tr("对方一直没有回应，可能听不到 AI。你可以直接问一句", "No answer. They may not hear the AI, so ask them yourself")
            call.quiet -> tr("听不到对方。如果开着手机自带的通话录音，请先关掉", "No sound from the other side. If the phone itself records calls, turn that off")
            call.speaking -> tr("AI 正在说", "The AI is speaking")
            call.sees -> tr("正在听和看", "Listening and looking")
            call.task.look && call.looks && call.phase == OutboundPhase.TALKING -> tr("正在听，回到通话应用才看得到画面", "Listening. It sees the picture once you are back in the call")
            else -> tr("正在听", "Listening")
        }
        // Read aloud only when it changes.
        status?.let { if (it.text.toString() != now) it.text = now }
        talk?.text = written(call.lines.takeLast(6), call.task.listen)
            .ifBlank { tr("通话内容会显示在这里，文字不会保存。", "What is said shows up here. The text is not kept.") }
    }

    private fun written(lines: List<OutboundLine>, listens: Boolean) = lines.joinToString("\n\n") {
        val by = when (it.by) {
            OutboundSpeaker.THEM -> tr("对方", "Them")
            OutboundSpeaker.OWNER -> tr("我", "Me")
            OutboundSpeaker.AI -> if (listens) tr("AI 提醒", "AI note") else "AI"
        }
        "$by${tr("：", ": ")}${it.text}"
    }

    private fun form() = if (preparing) order() else home()

    private fun home() {
        preparing = false
        val column = AlookUi.page(this, tr("通话助手", "Call assistant"), tr("你和别人通话时，AI 旁听提醒你，或替你和对方说", "On your calls with others, the AI listens in for you, or does the talking")) { finish() }
        val apps = CallApps.all(this).filter { it.on }.map { ruleAppName(it.app) }
        val group = AlookUi.groupCard(this, palette)
        AlookUi.addGroupRow(group, palette, AlookUi.actionRow(this, palette, tr("通话时提示我", "Offer the AI on calls"),
            if (apps.isEmpty()) tr("选好应用，通话时点一下就开始", "Choose apps. During a call, one tap starts the AI")
            else tr("已开启：", "On for ") + apps.joinToString(tr("、", ", "))) { startActivity(CallAppsPage.intent(this)) })
        AlookUi.addGroupRow(group, palette, AlookUi.actionRow(this, palette, tr("先交代一件事再打", "Say what to do, then call"),
            tr("写好要办的事，接通后由 AI 替你说", "Write down what you want. Once they answer, the AI does the talking")) {
            preparing = true
            order()
        })
        column.addView(group)
        column.text(tr("AI 不能拨号、接听或挂断。对方同意、你点「开始」之后，通话声音才会发到云端。", "The AI cannot dial, answer or hang up. Sound goes online only after they agree and you start it."))
    }

    /** From the call itself the way back leads there. */
    private fun leaveOrder() = if (intent.getStringExtra(APP) != null) finish() else home()

    private fun order() {
        val column = AlookUi.page(this, tr("先交代一件事再打", "Say what to do, then call"), tr("接通后由 AI 替你和对方说", "Once they answer, the AI does the talking")) { leaveOrder() }
        val card = AlookUi.card(this, palette, paddingDp = 14)
        card.field(tr("要办的事", "What to ask"), tr("例如：问明天下午四点能不能修车，最晚几点到。只问，别预约。", "For example: Ask whether they can repair the car tomorrow at four. Only ask, do not book."), draft.goal, lines = 3) { draft = draft.copy(goal = it) }
        val facts = card.field(tr("可以告诉对方的信息", "What they may be told"), tr("可不填。没写的，AI 会说不知道", "Optional. The AI says it does not know the rest"), draft.facts, lines = 2) { draft = draft.copy(facts = it) }
        val note = AlookUi.bodyText(this, palette, tr("从聊天、日历、邮箱里找，填在上面由你过目", "From your chat, calendar and mail. It goes above, for you to check"))
        lateinit var button: TextView
        button = card.button(tr("让助手帮我备资料", "Have my bot gather this")) { gather(facts, button, note) }
        card.addView(note, gap(0))
        column.addView(card)
        val call = AlookUi.card(this, palette, paddingDp = 14)
        call.field(tr("电话号码", "Phone number"), tr("用微信、WhatsApp 等应用打就留空", "Leave empty to call in an app such as WhatsApp"), number, type = InputType.TYPE_CLASS_PHONE) { number = it }
        call.text(tr("通话语言", "Language"), muted = false)
        call.choices(listOf("中文", "English"), if (draft.english) 1 else 0) { draft = draft.copy(english = it == 1) }
        call.text(tr("自动录制", "Record automatically"), muted = false)
        call.choices(tapeChoices(this), draft.tape.ordinal) {
            draft = draft.copy(tape = CallTape.entries[it])
            if (draft.app == null) CallApps.orderTape(this, draft.tape)
        }
        call.text(tapeNote(this))
        column.addView(call)
        column.button(tr("下一步", "Next"), "primary") { prepare() }
        column.text(tr("电话号码只留在这台手机上。对方同意、你点「开始」之后，通话声音（包括你说的话）才会发到云端。",
            "The number stays on this phone. The sound of the call, your voice included, goes online only after they agree and you start it."))
    }

    private fun gather(facts: EditText, button: TextView, note: TextView) {
        val task = draft
        if (task.goal.isBlank()) return Toast.makeText(this, tr("请先写要办的事", "Say what to ask first"), Toast.LENGTH_LONG).show()
        if (task.goal.trim().length > MAX_TASK_CHARS || task.facts.trim().length > MAX_TASK_CHARS) return Toast.makeText(this, tooLong(), Toast.LENGTH_LONG).show()
        AlookUi.styleButton(button, palette, "secondary", enabled = false)
        note.text = tr("助手正在找，最多等五分钟，进展看聊天…", "Your bot is looking, for up to five minutes. Your chat shows how it goes…")
        scope.launch {
            note.text = try {
                val (found, missing) = gathered(askInChat(this@OutboundCallPage, task, null))
                val (filled, left) = withFacts(draft.facts, found)
                facts.setText(filled)
                listOfNotNull(
                    if (found.isEmpty()) tr("没有找到用得上的资料。", "Nothing useful was found.") else tr("已填在上面，请看一遍，不想说的删掉。", "Added above. Check it, and delete what should not be told."),
                    if (left > 0) tr("有 $left 条放不下，没有填。", "$left did not fit and were left out.") else null,
                    if (missing.isNotEmpty()) tr("还缺：", "Still missing: ") + missing.joinToString(tr("；", "; ")) else null,
                ).joinToString("\n")
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                outboundReason(this@OutboundCallPage, error.message ?: "errand_failed")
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
        val listens = call.task.listen
        val column = AlookUi.page(this, tr("通话助手", "Call assistant"), call.task.goal) { finish() }
        call.reason?.let { column.text(outboundReason(this, it), muted = false).setTextColor(palette.danger) }
        if (!PhoneControlService.canNotify(this)) column.text(tr("Alook 的通知是关着的。代聊时只能回到这个页面接手。", "Notifications of Alook are off, so you can only take over on this page."), muted = false)
        if (OutboundCallService.tape.value?.running == true) recording(column)
        val card = AlookUi.card(this, palette, paddingDp = 14)
        val dial = call.task.number
        card.text(if (dial != null) tr("1. 拨出 $dial，等对方接听", "1. Call $dial and wait for an answer")
            else if (call.task.app != null) tr("1. 在「${ruleAppName(call.task.app)}」里保持通话", "1. Stay on the call in ${ruleAppName(call.task.app)}")
            else tr("1. 在微信、WhatsApp 等应用里打给对方，接通后回到这里", "1. Call them in WhatsApp or another app, then come back here"), muted = false)
        card.text(tr("2. 对对方说：", "2. Say to them:"), muted = false)
        card.text("“${call.task.consent}”", muted = false, size = 17f)
        card.text(if (listens) tr("3. 对方同意后，点「开始旁听」，再回到通话。", "3. Once they agree, tap “Let the AI listen” and go back to the call.")
            else tr("3. 对方同意后，点「开始代聊」。对方不同意，就由你自己说。", "3. Once they agree, tap “Let the AI talk”. If they do not, talk yourself."), muted = false)
        column.addView(card)
        val busy = call.check?.running == true
        column.button(if (listens) tr("开始旁听", "Let the AI listen") else tr("开始代聊", "Let the AI talk"), "primary") { begin() }.also { AlookUi.styleButton(it, palette, "primary", enabled = !busy) }
        if (dial != null) column.button(tr("打开拨号页", "Open the dialer")) { openDialer(dial) }
        // The test beeps into the call, which an AI that only listens never does.
        if (!listens) column.button(if (busy) tr("正在测试，请对方说句话…", "Testing. Ask them to say something…") else tr("测试通话声音", "Test the sound of the call")) {
            if (!askForShizuku()) OutboundCallService.running?.check()
        }.also { AlookUi.styleButton(it, palette, "secondary", enabled = !busy) }
        val checked = call.check?.takeUnless { it.running }
        if (checked != null) column.addView(checkCard(checked))
        else if (!listens) column.text(tr("第一次用，建议先打给自己的另一部手机测试：会往电话里放三声提示音，不联网。", "The first time, test with another phone of yours. It plays three beeps into the call and stays offline."))
        val group = AlookUi.groupCard(this, palette)
        withOwner(group, call)
        column.addView(group)
        column.button(tr("取消", "Cancel"), "ghost") { again(call) }
    }

    private fun withOwner(group: LinearLayout, call: OutboundCall) = AlookUi.addGroupRow(group, palette, AlookUi.toggleRow(this, palette, tr("AI 听得到我", "The AI hears me"),
        if (call.microphoneSilenced) tr("麦克风被系统静音了，AI 现在听不到你", "The system silenced the microphone. The AI cannot hear you now")
        else tr("你可以插话、补充，直接告诉 AI 怎么说，或说「查一下…」「帮我把…发给…」让助手去做。你的声音也会发到云端", "Cut in, tell the AI what to say, or say “look up…” or “send them…” to put your bot to work. Your voice goes online too"), call.withOwner) { on, _ -> OutboundCallService.running?.withOwner(on) })

    private fun checkCard(check: OutboundCheck) = AlookUi.card(this, palette, paddingDp = 14).apply {
        text(if (check.heard) tr("✓ 收到了对方的声音", "✓ The other side was heard") else tr("✕ 没有收到对方的声音。请对方说话再测一次", "✕ Nothing was heard. Ask them to speak and test again"), muted = false)
        text(if (check.ownerHeard) tr("✓ 收到了你的声音", "✓ You were heard") else tr("✕ 没有收到你的声音。请你也说句话再测一次", "✕ You were not heard. Say something too and test again"), muted = false)
        text(if (check.echo) tr("✕ 提示音又传了回来，AI 可能会听到自己", "✕ The beeps came back, so the AI may hear itself") else tr("✓ 没有回声", "✓ No echo"), muted = false)
        text(tr("请问一下对方：听到三声提示音了吗？", "Ask them: did you hear three beeps?"), muted = false)
        text(if (check.overApp) tr("这是应用里的通话。代聊时你的声音由 Alook 混进去，可以随时关掉。", "This call runs in an app. Alook mixes your voice in, and you can turn that off.")
            else tr("这是 SIM 卡电话。你说话对方也听得到。想让对方只听到 AI，可在通话界面按静音再测一次，看提示音还在不在。", "This is a call over the SIM card, and they hear you too. To let them hear only the AI, mute the call and test again to see whether the beeps still arrive."))
    }

    private fun listening(call: OutboundCall) {
        val column = AlookUi.page(this, tr("AI 旁听中", "The AI is listening"), call.task.goal, onBack = null)
        status = column.text("", muted = false, size = 20f).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        column.button(tr("结束旁听", "Stop listening"), "danger-solid") { OutboundCallService.running?.takeOver() }.minimumHeight = dp(56)
        if (call.phase != OutboundPhase.TALKING) return
        recording(column)
        column.button(if (call.paused) tr("继续旁听", "Go on listening") else tr("先别听", "Pause")) { OutboundCallService.running?.pause(!call.paused) }
        call.lookup?.let { column.addView(lookupCard(it, listens = true)) }
        call.errand?.let { column.addView(errandCard(it, onCall = false)) }
        val card = AlookUi.card(this, palette, paddingDp = 14)
        val ask = card.field(tr("问 AI，只有你看得到", "Ask the AI. Only you see it"), tr("例如：他刚才说的是哪个型号？", "For example: which model did they just say?"), question) { question = it }
        card.button(tr("问", "Ask")) {
            OutboundCallService.running?.ask(question)
            ask.setText("")
        }
        card.field(tr("改由 AI 替你说", "Let the AI talk instead"), tr("要办的事，例如：把取车改到周五下午", "What to do, such as: move the pick-up to Friday afternoon"), wish, lines = 2) { wish = it }
        card.button(tr("对方同意了，让 AI 说", "They agree, let the AI talk")) {
            when {
                wish.isBlank() -> Toast.makeText(this, tr("请先写要办的事", "Say what to do first"), Toast.LENGTH_LONG).show()
                wish.trim().length > MAX_TASK_CHARS -> Toast.makeText(this, tooLong(), Toast.LENGTH_LONG).show()
                else -> {
                    val goal = wish
                    wish = ""
                    OutboundCallService.running?.speakInstead(goal)
                }
            }
        }
        column.addView(card)
        val group = AlookUi.groupCard(this, palette)
        AlookUi.addGroupRow(group, palette, AlookUi.toggleRow(this, palette, tr("AI 听得到我", "The AI hears me"),
            if (call.microphoneSilenced) tr("麦克风被系统静音了，AI 现在听不到你", "The system silenced the microphone. The AI cannot hear you now")
            else tr("你的声音也会发到云端。你可以说「查一下…」「帮我把…发给…」让助手去做，对方也听得到", "Your voice goes online too. Say “look up…” or “send them…” to put your bot to work. They hear it as well"), call.withOwner) { on, _ -> OutboundCallService.running?.withOwner(on) })
        if (call.task.look) AlookUi.addGroupRow(group, palette, AlookUi.toggleRow(this, palette, tr("AI 看画面", "The AI sees the call"),
            if (call.cannotLook) tr("现在用的模型不支持看图，只能听", "The present model takes no pictures and can only listen") else tr("只发这个通话应用的窗口", "Only the window of the call is sent"), call.looks) { on, _ -> OutboundCallService.running?.looks(on) })
        column.addView(group)
        val said = AlookUi.card(this, palette, paddingDp = 14)
        talk = said.text("", muted = false)
        column.addView(said)
    }

    private fun talking(call: OutboundCall) {
        if (call.task.listen) return listening(call)
        val column = AlookUi.page(this, tr("AI 代聊中", "The AI is on the call"), call.task.goal, onBack = null)
        status = column.text("", muted = false, size = 20f).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        column.button(tr("我来接", "Take over"), "danger-solid") { OutboundCallService.running?.takeOver() }.minimumHeight = dp(72)
        volumeControlStream = if (call.overApp) AudioManager.STREAM_MUSIC else AudioManager.USE_DEFAULT_STREAM_TYPE
        if (call.phase != OutboundPhase.TALKING) return
        recording(column)
        column.button(if (call.paused) tr("让 AI 继续", "Let the AI go on") else tr("AI 先停一下", "Pause the AI")) { OutboundCallService.running?.pause(!call.paused) }
        call.lookup?.let { column.addView(lookupCard(it)) }
        call.errand?.let { column.addView(errandCard(it, onCall = true)) }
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

    private fun lookupCard(lookup: OutboundLookup, listens: Boolean = false) = AlookUi.card(this, palette, paddingDp = 14).apply {
        fun answer(tell: Boolean) { OutboundCallService.running?.answerLookup(tell) }
        fun harder() = button(tr("用全部工具再查", "Look again with all tools")) { OutboundCallService.running?.lookWithAllTools() }
        text((if (lookup.byOther) tr("对方问到，助手在查：", "They asked, so your bot looks up: ") else tr("你让助手查：", "You asked your bot: ")) + lookup.question)
        when {
            lookup.answer != null -> {
                text(lookup.answer, muted = false, size = 17f)
                if (!listens) button(tr("让 AI 告诉对方", "Let the AI tell them"), "primary") { answer(true) }
                harder()
                button(if (listens) tr("知道了", "OK") else tr("先不说", "Not now")) { answer(false) }
            }
            lookup.reason != null -> {
                text(outboundReason(context, lookup.reason), muted = false)
                harder()
                button(tr("知道了", "OK")) { answer(false) }
            }
            else -> {
                text(tr("正在查，最多一分钟…", "Looking, for up to a minute…"), muted = false)
                button(tr("不查了", "Stop")) { answer(false) }
            }
        }
    }

    private fun errandCard(errand: OutboundErrand, onCall: Boolean) = AlookUi.card(this, palette, paddingDp = 14).apply {
        fun close(tell: Boolean) { OutboundCallService.running?.answerErrand(tell) }
        text(when {
            !errand.started -> tr("要让助手去办吗？", "Shall your bot do this?")
            errand.look -> tr("助手用全部工具查：", "Your bot looks up with all of its tools: ") + errand.text
            else -> tr("你让助手办：", "You asked your bot to: ") + errand.text
        })
        when {
            !errand.started -> {
                text(errand.text, muted = false, size = 17f)
                text(tr("会发到你和助手的聊天里，由它用平时的工具去办。", "This goes to your chat, and your bot does it with its usual tools."))
                button(tr("去办", "Do it"), "primary") { OutboundCallService.running?.startErrand() }
                button(tr("不用", "No")) { close(false) }
            }
            errand.answer != null -> {
                text(errand.answer, muted = false, size = 17f)
                if (onCall) button(tr("让 AI 告诉对方", "Let the AI tell them"), "primary") { close(true) }
                button(if (onCall) tr("先不说", "Not now") else tr("知道了", "OK")) { close(false) }
            }
            errand.reason != null -> {
                text(outboundReason(context, errand.reason), muted = false)
                button(tr("知道了", "OK")) { close(false) }
            }
            else -> {
                text(tr("正在办，最多等五分钟。结果也会发在聊天里。", "Working on it, for up to five minutes. The result is in your chat, too."), muted = false)
                button(tr("不等了", "Stop waiting")) { close(false) }
            }
        }
    }

    private fun result(call: OutboundCall) {
        val column = AlookUi.page(this, outboundReason(this, call.reason.orEmpty()), call.task.goal) { finish() }
        val listened = call.task.listen
        val notes = if (listened) call.lines.filter { it.by == OutboundSpeaker.AI }.map { it.text } else emptyList()
        // Hints and pictures are worth keeping even when the summary failed.
        val report = call.report ?: OutboundReport(emptyList(), emptyList(), emptyList()).takeIf { call.phase == OutboundPhase.OVER && (notes.isNotEmpty() || call.kept > 0) }
        val recorded = OutboundCallService.tape.value?.running == false
        if (!recorded) recording(column)
        if (call.phase == OutboundPhase.SUMMING_UP) {
            column.text(if (listened) tr("AI 已经不听了。正在整理要点…", "The AI no longer listens. Summing up…") else tr("AI 已经离开通话，你可以直接说。正在整理结果…", "The AI has left the call, so you can talk. Summing up…"), muted = false)
            return
        }
        call.errand?.let { column.addView(errandCard(it, onCall = false)) }
        if (report == null) {
            column.text(tr("这次没有整理出结果。", "There is no result this time."), muted = false)
            if (call.lines.isNotEmpty()) column.addView(AlookUi.card(this, palette, paddingDp = 14).apply {
                text(written(call.lines, listened), muted = false)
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
            part(if (listened) tr("还不清楚", "Still unclear") else tr("没有问到", "Not answered"), report.open.map { it to null })
            part(tr("等你决定", "For you to decide"), report.owner.map { it to null })
            part(tr("通话中的提醒", "Notes during the call"), notes.map { it to null })
            pictures(column)
            column.button(tr("让助手接着办", "Let my bot take it from here"), "primary") { save(call.task, report, notes, goOn = true) }
            column.button(tr("只存进聊天", "Only keep it in the chat")) { save(call.task, report, notes, goOn = false) }
        }
        if (recorded) recording(column)
        column.text(if (recorded) tr("关闭后结果就没有了，除非已经存进聊天。录制的文件会留在手机里。", "The result is gone after closing, unless it is in the chat. The recording stays on the phone.")
            else tr("关闭后结果就没有了，除非已经存进聊天。", "The result is gone after closing, unless it is in the chat."))
        column.button(tr("关闭", "Close")) {
            OutboundCallService.drop()
            finish()
        }
        column.button(tr("再打一通", "Another call"), "ghost") { again(call) }
    }

    private fun again(call: OutboundCall) {
        draft = call.task.run { copy(number = null, id = UUID.randomUUID().toString(), listen = false, look = false, earlier = "", goal = if (listen) "" else goal) }
        number = call.task.number.orEmpty()
        preparing = draft.goal.isNotBlank()
        OutboundCallService.drop()
    }

    /** Says that the call is recorded, and afterwards where the file is. */
    private fun recording(column: LinearLayout) {
        val tape = OutboundCallService.tape.value ?: return
        val screen = tape.kind == CallTape.SCREEN
        val kind = if (screen) tr("录音录屏", "Sound and screen") else tr("录音", "Sound")
        val problem = tape.problem?.let { outboundReason(this, it) }
        val file = tape.file
        if (!tape.running && file == null) {
            column.text(problem ?: outboundReason(this, "tape_failed"), muted = false)
            return
        }
        val group = AlookUi.groupCard(this, palette)
        if (file == null) {
            AlookUi.addGroupRow(group, palette, AlookUi.actionRow(this, palette, tr("● 正在录制：", "● Recording: ") + kind,
                problem ?: tr("到通话结束为止，只存在这台手机上", "Until the call ends. It stays on this phone"), showChevron = false))
            column.addView(group)
            column.button(tr("停止录制", "Stop recording")) { OutboundCallService.running?.stopTape() }
            return
        }
        column.addView(AlookUi.sectionHeader(this, palette, tr("录制", "Recording"), topMarginDp = 4))
        AlookUi.addGroupRow(group, palette, AlookUi.actionRow(this, palette, "$kind ${tapeTime(tape.seconds)}",
            listOfNotNull(problem, tr("在「${tapeFolder(screen)}」里，没有上传，点开播放", "In ${tapeFolder(screen)}, not uploaded. Tap to play")).joinToString("\n")) { play(file, screen) })
        column.addView(group)
        column.button(tr("删除这段录制", "Delete this recording"), "ghost") {
            AlertDialog.Builder(this).setTitle(tr("删除这段录制？", "Delete this recording?")).setMessage(tr("删除后找不回来。", "It cannot be brought back."))
                .setNegativeButton(tr("取消", "Cancel"), null)
                .setPositiveButton(tr("删除", "Delete")) { _, _ -> OutboundCallService.deleteTape(this) }.show()
        }
    }

    private fun play(file: Uri, screen: Boolean) {
        runCatching { startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(file, if (screen) "video/mp4" else "audio/mp4").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)) }
            .onFailure { Toast.makeText(this, tr("没有能播放的应用", "No app can play this"), Toast.LENGTH_LONG).show() }
    }

    /** What the owner kept from the call. */
    private fun pictures(column: LinearLayout) {
        val kept = OutboundCallService.running?.kept.orEmpty()
        if (kept.isEmpty()) return
        column.addView(AlookUi.sectionHeader(this, palette, tr("留下的画面，存的时候一起带上", "Pictures you kept. They are saved along"), topMarginDp = 4))
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        for (bytes in kept) row.addView(ImageView(this).apply {
            setImageBitmap(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = 2 }))
            adjustViewBounds = true
            contentDescription = tr("留下的画面", "A picture you kept")
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(160)).apply { marginEnd = dp(8) })
        column.addView(HorizontalScrollView(this).apply { addView(row) }, gap())
    }

    private fun save(task: OutboundTask, report: OutboundReport, notes: List<String>, goOn: Boolean) {
        if (saving) return
        saving = true
        val pictures = OutboundCallService.running?.kept.orEmpty().toList()
        scope.launch {
            val sent = withContext(Dispatchers.IO) {
                runCatching {
                    val api = checkNotNull(PersonalApi().bindSession())
                    val bot = ScreenBotPreference.id(this@OutboundCallPage) ?: ScreenChats.ownBots(api).first().getString("id")
                    val channel = ScreenChats.conversation(api, bot)
                    val files = JSONArray(pictures.mapIndexed { index, bytes -> ScreenChats.upload(api, channel, "call-${index + 1}.jpg", "image/jpeg", bytes) })
                    ScreenChats.post(api, channel, outboundReportText(AlookLocale.isChinese(this@OutboundCallPage), task, report, goOn, notes), attachments = files)
                }.isSuccess
            }
            saving = false
            Toast.makeText(this@OutboundCallPage, if (sent && goOn) tr("已交给助手，结果会发在聊天里", "Your bot is on it. The result will be in the chat") else if (sent) tr("已存进聊天", "Kept in the chat") else tr("没有确认发送，请到聊天里看一下", "Not confirmed. Check the chat"), Toast.LENGTH_LONG).show()
        }
    }
}
