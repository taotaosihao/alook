package ai.alook.android

import android.annotation.SuppressLint
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.telecom.TelecomManager
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.LinearLayout
import androidx.core.content.edit
import androidx.core.graphics.ColorUtils
import androidx.core.text.buildSpannedString
import androidx.core.text.color
import androidx.core.view.children
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

internal enum class StripAct(private val zh: String, private val en: String) {
    START("对方同意了，开始", "They agree, start"), DECLINE("不用", "No"), SETTINGS("设置", "Settings"),
    RETRY("再试一次", "Try again"), CLOSE("关闭", "Close"),
    DO("去办", "Do it"), DROP("不用", "No"), TELL_DONE("告诉对方", "Tell them"), DONE("知道了", "OK"),
    TELL("告诉对方", "Tell them"), KEEP("先不说", "Not now"), OK("知道了", "OK"),
    ASK("问", "Ask"), PICTURE("留图", "Keep picture"), LOOK("看画面", "Look"), LOOK_AWAY("停看", "Do not look"),
    SPEAK("让 AI 说", "Let the AI talk"), RESUME("继续", "Go on"), STOP("结束旁听", "Stop"), TAKE_OVER("我来接", "Take over"), STOP_TAPE("停止录制", "Stop recording");

    fun label(chinese: Boolean) = if (chinese) zh else en
}

/** `calm` only says how things stand. Nobody has to read it. */
internal data class StripContent(val text: String, val acts: List<StripAct>, val urgent: Boolean = false, val calm: Boolean = false)

/** What the owner reads during a call. There is one thing at a time: trouble first, then what waits for a decision, then what was found, then a hint. */
internal fun callStrip(chinese: Boolean, call: OutboundCall, note: String?, open: Boolean, taping: Boolean = false, reason: (String) -> String): StripContent {
    fun say(zh: String, en: String) = if (chinese) zh else en
    val listens = call.task.listen
    if (call.phase == OutboundPhase.CONNECTING) return StripContent(say("AI 正在接入…", "The AI is joining…"), listOf(StripAct.CLOSE), calm = true)
    if (call.phase == OutboundPhase.WAITING) return StripContent(call.reason?.let(reason).orEmpty(), listOfNotNull(StripAct.RETRY, StripAct.CLOSE, StripAct.STOP_TAPE.takeIf { taping }), urgent = true)
    val stopTape = StripAct.STOP_TAPE.takeIf { taping && open }
    val more = when {
        !listens -> listOfNotNull(StripAct.TAKE_OVER, stopTape)
        !open -> emptyList()
        else -> listOfNotNull(StripAct.ASK, StripAct.PICTURE.takeIf { call.sees },
            if (!call.task.look || call.cannotLook) null else if (call.looks) StripAct.LOOK_AWAY else StripAct.LOOK, StripAct.SPEAK, stopTape, StripAct.STOP)
    }
    fun part(text: String, vararg acts: StripAct, urgent: Boolean = false, calm: Boolean = false) = StripContent(text, acts.toList() + more, urgent, calm)
    val lookup = call.lookup
    val errand = call.errand
    return when {
        call.paused -> part(say("已暂停，AI 听不到也看不到", "Paused. The AI neither hears nor sees"), StripAct.RESUME)
        call.quiet -> part(say("听不到对方。如果开着手机自带的通话录音，请先关掉", "No sound from the other side. If the phone itself records calls, turn that off"), urgent = true)
        call.unheard -> part(say("对方可能听不到 AI，你可以直接问一句", "They may not hear the AI. Ask them yourself"), urgent = true)
        errand != null && !errand.started -> part(say("要让助手去办吗？\n", "Shall your bot do this?\n") + errand.text, StripAct.DO, StripAct.DROP)
        errand?.answer != null -> if (listens) part(errand.answer, StripAct.DONE) else part(errand.answer, StripAct.TELL_DONE, StripAct.DONE)
        errand?.reason != null -> part(reason(errand.reason), StripAct.DONE)
        lookup?.answer != null -> if (listens) part(lookup.answer, StripAct.OK) else part(lookup.answer, StripAct.TELL, StripAct.KEEP)
        lookup?.reason != null -> part(reason(lookup.reason), StripAct.OK)
        note != null -> part(note)
        else -> part(when {
            errand != null -> say("助手正在办…", "Your bot is on it…")
            lookup != null -> say("助手正在查：", "Your bot looks up: ") + lookup.question
            !listens -> if (call.speaking) say("AI 正在说", "The AI is speaking") else say("AI 正在听", "The AI is listening")
            call.sees -> say("AI 正在听和看", "The AI hears and sees")
            call.looks -> say("AI 正在听，看不到画面", "The AI is listening and sees nothing")
            else -> say("AI 正在听", "The AI is listening")
        } + if (call.withOwner && call.microphoneSilenced) say("（听不到你）", " (it cannot hear you)") else "", calm = true)
    }
}

/** Thin enough to see the call through it, unless there is something to read, to write or to decide. */
internal fun stripOpacity(reads: Boolean) = if (reads) 0.92f else 0.7f

/** A strip on top of the call. It offers the AI in the apps that the owner has chosen, and shows what comes of it. */
@SuppressLint("ClickableViewAccessibility", "NewApi")
internal class CallStrip(private val service: LocalControl) {
    private val wm = service.getSystemService(WindowManager::class.java)
    private val audio = service.getSystemService(AudioManager::class.java)
    private val keyguard = service.getSystemService(KeyguardManager::class.java)
    private val power = service.getSystemService(PowerManager::class.java)
    private val prefs = service.getSharedPreferences("call_strip", Context.MODE_PRIVATE)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val palette = service.alookPalette()
    private val chinese = AlookLocale.isChinese(service)
    private val mode = MutableStateFlow(audio.mode)
    private val modeListener by lazy { AudioManager.OnModeChangedListener { mode.value = it } }
    /** Changes with every tap on the strip. */
    private val open = MutableStateFlow(false)
    private var asking = false
    private var moving = false
    private var shown: StripContent? = null
    private var shownAlpha = -1
    private var offered: CallApp? = null
    /** Tells whether the picture of the offered app can be seen. The look stays on the phone. */
    private var sees: Boolean? = null
    private var looking: Job? = null

    private val params = overlay(minOf(service.resources.displayMetrics.widthPixels - service.dp(24), service.dp(400)), WindowManager.LayoutParams.WRAP_CONTENT)
        .apply { gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL }
    private val line = AlookUi.bodyText(service, palette, "", muted = false).apply {
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        setPadding(service.dp(4), service.dp(4), service.dp(4), service.dp(4))
        ellipsize = TextUtils.TruncateAt.END
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    /** What is recorded, and for how long. It changes every second, so it is not read aloud. */
    private val tapeLine = AlookUi.bodyText(service, palette, "", muted = false).apply {
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
        setPadding(service.dp(4), 0, service.dp(4), 0)
        visibility = View.GONE
    }
    private val buttons = ButtonRows(service, service.dp(8))
    private val question = AlookUi.inputField(service, palette, service.tr("问 AI，只有你看得到", "Ask the AI. Only you see it")).apply {
        isSingleLine = true
        imeOptions = EditorInfo.IME_ACTION_SEND
        visibility = View.GONE
        setOnEditorActionListener { _, _, _ -> send(); true }
    }
    private val card = LinearLayout(service).apply {
        orientation = LinearLayout.VERTICAL
        elevation = service.dpF(6f)
        setPadding(service.dp(10), service.dp(6), service.dp(10), service.dp(8))
        addView(tapeLine)
        addView(line)
        addView(question)
        addView(buttons)
    }

    fun start() {
        if (Build.VERSION.SDK_INT < 31) return
        audio.addOnModeChangedListener(service.mainExecutor, modeListener)
        for (text in listOf(tapeLine, line)) dragBy(text)
        scope.launch {
            combine(mode, OutboundCallService.call, open, OutboundCallService.tape) { mode, _, _, _ -> mode }.collectLatest { mode ->
                if (mode != AudioManager.MODE_IN_COMMUNICATION && mode != AudioManager.MODE_IN_CALL) {
                    settled = false
                    active = false
                    offered = null
                    return@collectLatest hide()
                }
                while (true) {
                    refresh()
                    delay(TICK_MS)
                }
            }
        }
    }

    private suspend fun refresh() {
        if (keyguard.isKeyguardLocked || !power.isInteractive || OutboundCallPage.visible) return hide()
        val call = OutboundCallService.call.value
        val taping = OutboundCallService.tape.value?.running == true
        if (call?.phase == OutboundPhase.TALKING) active = true
        else if (active && (call == null || call.phase == OutboundPhase.OVER)) {
            active = false
            // After a lost connection the owner may want to go on.
            settled = call?.reason !in setOf("lost", "network")
        }
        when (call?.phase) {
            OutboundPhase.CONNECTING, OutboundPhase.TALKING -> {
                offered = null
                show(callStrip(chinese, call, freshNote(call), open.value, taping) { outboundReason(service, it) })
            }
            OutboundPhase.WAITING -> if (call.reason != null) show(callStrip(chinese, call, null, open.value, taping) { outboundReason(service, it) }) else rest()
            OutboundPhase.SUMMING_UP -> rest()
            null, OutboundPhase.OVER -> offer(unsaved = call?.report != null)
        }
    }

    /** There is nothing to say. As long as the call is recorded, that stays in sight. */
    private fun rest() {
        if (OutboundCallService.tape.value?.running != true) return hide()
        show(StripContent(service.tr("AI 不在通话里，录制还在继续", "The AI is not on the call. The recording goes on"), listOf(StripAct.STOP_TAPE), calm = true))
    }

    /** A hint is gone after a while, so that an old one is not taken for new. */
    private fun freshNote(call: OutboundCall): String? {
        if (!call.task.listen) return null
        val last = call.lines.lastOrNull { it.by == OutboundSpeaker.AI }
        if (last != noted) {
            noted = last
            notedAt = System.currentTimeMillis()
        }
        return last?.text?.takeIf { System.currentTimeMillis() - notedAt < NOTE_MS }
    }

    private suspend fun offer(unsaved: Boolean) {
        val phone = runCatching { service.getSystemService(TelecomManager::class.java).defaultDialerPackage }.getOrNull()
        val app = callAppInFront(PhoneEvents.foregroundApp(service), mode.value, phone)
        val settings = app?.takeIf { !settled }?.let { CallApps.find(service, it) }?.takeIf { it.on }
        if (settings == null) {
            offered = null
            // Our own question may have taken the focus for a moment.
            return rest()
        }
        if (offered?.app != settings.app) {
            offered = settings
            sees = null
            looking?.cancel()
            // Passing through an app is no reason to ask.
            delay(TICK_MS)
            if (settings.task().look && mode.value == AudioManager.MODE_IN_COMMUNICATION) looking = scope.launch { sees = callView(settings.app) != null }
            return
        }
        offered = settings
        val task = settings.task()
        val name = service.ruleAppName(settings.app)
        show(StripContent(listOfNotNull(
            service.tr("「$name」通话中，要打开通话助手吗？", "You are on a call in $name. Bring in the AI?"),
            callAppText(chinese, settings),
            if (sees == false) service.tr("现在看不到这个应用的画面，只能听声音", "The picture of this app cannot be seen now, only heard") else null,
            service.tr("先对对方说：", "First say to them: ") + "“${task.consent}”",
            if (unsaved) service.tr("上一通的结果还没存，开始后就没有了", "The result of your last call is not kept yet. Starting discards it") else null,
        ).joinToString("\n"), listOf(StripAct.START, StripAct.DECLINE, StripAct.SETTINGS)))
    }

    private fun show(content: StripContent) {
        // While the owner writes, only the text above may change.
        if (content != shown) {
            line.text = content.text
            line.setTextColor(if (content.urgent) palette.danger else palette.foreground)
            if (content.acts != shown?.acts || buttons.childCount == 0) {
                buttons.removeAllViews()
                for (act in content.acts) buttons.addView(AlookUi.chip(service, palette, act.label(chinese), active = act in main) { run(act) })
                buttons.visibility = if (content.acts.isEmpty()) View.GONE else View.VISIBLE
            }
            shown = content
        }
        line.maxLines = if (open.value || offered != null) 14 else 4
        showTape()
        val alpha = (stripOpacity(reads = !content.calm || open.value || asking) * 255).roundToInt()
        if (alpha != shownAlpha) {
            shownAlpha = alpha
            card.background = AlookUi.rounded(ColorUtils.setAlphaComponent(palette.card, alpha), service.dpF(14f), palette.border, service.dp(1).coerceAtLeast(1))
        }
        if (card.parent != null) return
        params.y = wm.dockRange(params.width, card.height).top(prefs.getFloat("top", 0.06f))
        runCatching { wm.addView(card, params) }
    }

    private fun showTape() {
        val tape = OutboundCallService.tape.value?.takeIf { it.running }
        tapeLine.visibility = if (tape == null) View.GONE else View.VISIBLE
        if (tape == null) return
        val kind = if (tape.kind == CallTape.SCREEN) service.tr("录音录屏", "Recording sound and screen") else service.tr("录音", "Recording")
        tapeLine.text = buildSpannedString {
            color(palette.danger) { append("● ") }
            append("$kind ${tapeTime((SystemClock.elapsedRealtime() - tape.startedAt) / 1_000)}")
            if (tape.problem != null) append(service.tr("（录不到屏幕）", " (no screen)"))
        }
    }

    private fun hide() {
        write(false)
        if (card.parent != null) wm.removeViewImmediate(card)
    }

    private fun run(act: StripAct) {
        val call = OutboundCallService.running
        when (act) {
            StripAct.START -> offered?.let(::begin)
            StripAct.DECLINE -> { settled = true; offered = null; hide() }
            StripAct.SETTINGS -> offered?.let { openPage(CallAppsPage.intent(service, it.app)) }
            StripAct.RETRY -> if (ShizukuDisplay.unavailableReason() == null) call?.begin() else openPage(OutboundCallPage.intent(service, OutboundCallPage.BEGIN))
            StripAct.CLOSE -> { settled = true; OutboundCallService.drop() }
            StripAct.DO -> call?.startErrand()
            StripAct.DROP, StripAct.DONE -> call?.answerErrand(tell = false)
            StripAct.TELL_DONE -> call?.answerErrand(tell = true)
            StripAct.TELL -> call?.answerLookup(tell = true)
            StripAct.KEEP, StripAct.OK -> call?.answerLookup(tell = false)
            StripAct.ASK -> write(!asking)
            StripAct.PICTURE -> call?.keepView()
            StripAct.LOOK -> call?.looks(true)
            StripAct.LOOK_AWAY -> call?.looks(false)
            StripAct.SPEAK -> openPage(OutboundCallPage.intent(service))
            StripAct.RESUME -> call?.pause(false)
            StripAct.STOP, StripAct.TAKE_OVER -> call?.takeOver()
            StripAct.STOP_TAPE -> call?.stopTape()
        }
    }

    /** Starts with the owner's defaults. A page opens only when something is missing. */
    private fun begin(settings: CallApp) {
        val task = settings.task()
        offered = null
        if (task.goal.isBlank()) return openPage(OutboundCallPage.intent(service, app = settings.app))
        if (ShizukuDisplay.unavailableReason() == null && runCatching { OutboundCallService.start(service, task) }.isSuccess) return
        OutboundCallService.offer(task)
        openPage(OutboundCallPage.intent(service, OutboundCallPage.BEGIN))
    }

    private fun openPage(intent: Intent) {
        hide()
        service.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    private fun send() {
        OutboundCallService.running?.ask(question.text.toString())
        write(false)
    }

    /** The call stays in front. Only the keyboard comes and goes. */
    private fun write(on: Boolean) {
        if (asking == on) return
        asking = on
        question.visibility = if (on) View.VISIBLE else View.GONE
        params.flags = if (on) params.flags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE.inv() else params.flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
        if (card.parent != null) wm.updateViewLayout(card, params)
        val keyboard = service.getSystemService(InputMethodManager::class.java)
        if (!on) {
            question.setText("")
            keyboard.hideSoftInputFromWindow(question.windowToken, 0)
            return
        }
        question.requestFocus()
        question.post { keyboard.showSoftInput(question, InputMethodManager.SHOW_IMPLICIT) }
    }

    /** Moves up and down by its text, which still answers a tap. */
    private fun dragBy(view: View) {
        val slop = ViewConfiguration.get(service).scaledTouchSlop
        var from = 0f
        var y = 0
        view.setOnClickListener { open.value = !open.value }
        view.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> { from = event.rawY; y = params.y; moving = false }
                MotionEvent.ACTION_MOVE -> {
                    val by = event.rawY - from
                    if (abs(by) > slop) moving = true
                    if (moving && card.parent != null) {
                        params.y = (y + by.toInt()).coerceIn(0, wm.dockRange(params.width, card.height).vertical)
                        wm.updateViewLayout(card, params)
                    }
                }
                MotionEvent.ACTION_UP -> if (moving) prefs.edit { putFloat("top", wm.dockRange(params.width, card.height).fraction(params.y)) } else view.performClick()
            }
            true
        }
    }

    fun close() {
        if (Build.VERSION.SDK_INT >= 31) audio.removeOnModeChangedListener(modeListener)
        scope.cancel()
        hide()
    }

    private companion object {
        const val TICK_MS = 1_000L
        const val NOTE_MS = 30_000L
        val main = setOf(StripAct.START, StripAct.DO, StripAct.TELL, StripAct.TELL_DONE, StripAct.RETRY, StripAct.TAKE_OVER, StripAct.RESUME)
        // These outlast a turn of the phone, which builds the strip anew.
        /** The owner does not want the AI on this call, or not any more. */
        var settled = false
        /** The AI is on this call, or was. */
        var active = false
        var noted: OutboundLine? = null
        var notedAt = 0L
    }
}

/** What does not fit goes into the next line, so that no button is out of sight. */
private class ButtonRows(context: Context, private val gap: Int) : ViewGroup(context) {
    override fun generateDefaultLayoutParams() = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        measureChildren(widthMeasureSpec, MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED))
        val width = MeasureSpec.getSize(widthMeasureSpec)
        setMeasuredDimension(width, place(width) { _, _, _ -> })
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        place(right - left) { button, x, y -> button.layout(x, y, x + button.measuredWidth, y + button.measuredHeight) }
    }

    /** Gives the height that all lines take. */
    private inline fun place(width: Int, put: (View, Int, Int) -> Unit): Int {
        var x = 0
        var y = 0
        var line = 0
        for (button in children) {
            if (x > 0 && x + button.measuredWidth > width) {
                x = 0
                y += line + gap
                line = 0
            }
            put(button, x, y)
            x += button.measuredWidth + gap
            line = maxOf(line, button.measuredHeight)
        }
        return y + line
    }
}
