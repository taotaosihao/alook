package ai.alook.android

import android.annotation.SuppressLint
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.PowerManager
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.edit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlin.math.abs

internal const val MINI_IDLE_MS = 60_000L

/** The small window follows work: it comes with the first step and leaves a minute after the last one. */
internal fun miniWanted(state: PhoneDisplayState, reviewing: Boolean, idleMs: Long): Boolean = when (state) {
    is PhoneDisplayState.Virtual -> state.hasTask && (reviewing || state.confirmation || idleMs < MINI_IDLE_MS)
    is PhoneDisplayState.Manual -> state.move != null || state.handoff != null
    else -> false
}

/** A small window at the screen edge with the virtual display, while a bot uses it. */
@SuppressLint("ClickableViewAccessibility", "RtlHardcoded")
internal class PhoneMiniView(private val service: LocalControl, startClosed: Boolean = false) {
    private val wm = service.getSystemService(WindowManager::class.java)
    private val keyguard = service.getSystemService(KeyguardManager::class.java)
    private val power = service.getSystemService(PowerManager::class.java)
    private val prefs = PhoneControlHost.displayPrefs(service)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val palette = service.alookPalette()
    private val params = overlay(service.dp(WIDTH_DP), WindowManager.LayoutParams.WRAP_CONTENT)
    /** Closed by the owner until the bot has rested and starts again. */
    var closed = startClosed
        private set
    private var moving = false

    private val picture = ImageView(service).apply {
        scaleType = ImageView.ScaleType.FIT_CENTER
        contentDescription = service.tr("虚拟屏画面，点按放大", "Virtual display, tap to enlarge")
        background = AlookUi.rounded(palette.secondary, service.dpF(8f), palette.border, 0)
        clipToOutline = true
    }
    private val line = TextView(service).apply {
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
        typeface = AlookUi.mediumTypeface
        setTextColor(palette.foreground)
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
        setPadding(service.dp(4), service.dp(6), service.dp(4), service.dp(6))
    }
    private val action = AlookUi.button(service, palette, "", style = "primary") {
        PhoneNext.of(PhoneControlService.state.value, PhoneConfirmation.pending.value != null)?.run(service)
    }.apply {
        minimumHeight = service.dp(40)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        setPadding(service.dp(6), service.dp(8), service.dp(6), service.dp(8))
    }
    private val close = TextView(service).apply {
        text = "✕"
        gravity = Gravity.CENTER
        contentDescription = service.tr("关闭小窗", "Close")
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
        setTextColor(palette.foreground)
        background = AlookUi.rounded(palette.card, service.dpF(12f), palette.border, service.dp(1).coerceAtLeast(1))
        setOnClickListener { closed = true; hide() }
    }
    internal val card = FrameLayout(service).apply {
        background = AlookUi.rounded(palette.card, service.dpF(12f), palette.border, service.dp(1).coerceAtLeast(1))
        elevation = service.dpF(4f)
        val inset = service.dp(4)
        setPadding(inset, inset, inset, inset)
        addView(LinearLayout(service).apply {
            orientation = LinearLayout.VERTICAL
            val screen = service.resources.displayMetrics
            val height = service.dp(WIDTH_DP - 8).toLong() * screen.heightPixels / screen.widthPixels.coerceAtLeast(1)
            addView(picture, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, height.toInt().coerceIn(service.dp(60), service.dp(230))))
            addView(line, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            addView(action, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        })
        addView(close, FrameLayout.LayoutParams(service.dp(28), service.dp(28), Gravity.TOP or Gravity.RIGHT))
    }

    fun start() {
        follow(picture) { service.startActivity(PersonalSettings.intent(service, PersonalSettings.Page.PREVIEW).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        follow(line) { }
        // The window grows and shrinks with its content, and must stay on the screen.
        card.addOnLayoutChangeListener { _, _, top, _, bottom, _, oldTop, _, oldBottom ->
            if (bottom - top != oldBottom - oldTop) card.post { if (!moving) place() }
        }
        scope.launch {
            combine(PhoneControlService.state, PhoneSteps.current, PhoneConfirmation.pending, ::Triple).collectLatest { (state, steps, review) ->
                if (state !is PhoneDisplayState.Virtual && state !is PhoneDisplayState.Manual) {
                    closed = false
                    return@collectLatest hide()
                }
                while (true) {
                    val wanted = miniWanted(state, review != null, PhoneSteps.idleMs())
                    if (!wanted) closed = false
                    val visible = wanted && !closed && PhoneControlHost.miniView(service) && !keyguard.isKeyguardLocked && power.isInteractive &&
                        service.foregroundActivity !in ownPages
                    if (visible) {
                        render(state, steps.lastOrNull(), review != null)
                        show()
                        if (state is PhoneDisplayState.Virtual) ownerFrame(EDGE)?.let(::draw)
                    } else hide()
                    delay(if (visible) FRAME_MS else HIDDEN_MS)
                }
            }
        }
    }

    internal fun draw(image: Bitmap) = picture.setImageBitmap(image)

    internal fun render(state: PhoneDisplayState, step: PhoneStep?, reviewing: Boolean) {
        val manual = state is PhoneDisplayState.Manual
        picture.visibility = if (manual) View.GONE else View.VISIBLE
        close.visibility = if (manual) View.GONE else View.VISIBLE
        line.text = when {
            state is PhoneDisplayState.Manual && state.move == null && state.error == null ->
                service.tr("你已接管，Bot 已暂停", "You took over. The bot is paused")
            manual || (state as? PhoneDisplayState.Virtual)?.confirmation == true -> displayMessage(state)?.let(service::getString)
            else -> step?.line(service)
        }
        val next = PhoneNext.of(state, reviewing)
        action.text = next?.short(service)
        action.visibility = if (next == null) View.GONE else View.VISIBLE
    }

    private fun show() {
        if (card.parent != null) return
        place()
        wm.addView(card, params)
    }

    private fun hide() {
        if (card.parent == null) return
        wm.removeViewImmediate(card)
        picture.setImageBitmap(null)
    }

    private fun range() = wm.dockRange(params.width, card.height)

    fun place() {
        params.gravity = Gravity.TOP or if (prefs.getBoolean("mini_left", true)) Gravity.LEFT else Gravity.RIGHT
        params.x = service.dp(8)
        params.y = range().top(prefs.getFloat("mini_top", 0.12f))
        if (card.parent != null) wm.updateViewLayout(card, params)
    }

    /** Drags the window by [view], which still answers a tap. */
    private fun follow(view: View, onTap: () -> Unit) {
        val slop = ViewConfiguration.get(service).scaledTouchSlop
        var downX = 0f
        var downY = 0f
        var x = 0
        var y = 0
        view.setOnClickListener { onTap() }
        view.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> { downX = event.rawX; downY = event.rawY; x = params.x; y = params.y; moving = false }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - downX
                    val dy = event.rawY - downY
                    if (abs(dx) > slop || abs(dy) > slop) moving = true
                    if (moving) {
                        val range = range()
                        params.x = (x + if (prefs.getBoolean("mini_left", true)) dx.toInt() else -dx.toInt()).coerceIn(0, range.horizontal)
                        params.y = (y + dy.toInt()).coerceIn(0, range.vertical)
                        if (card.parent != null) wm.updateViewLayout(card, params)
                    }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    if (moving) {
                        val range = range()
                        prefs.edit {
                            putBoolean("mini_left", range.dockLeft(prefs.getBoolean("mini_left", true), params.x))
                            putFloat("mini_top", range.fraction(params.y))
                        }
                        moving = false
                        place()
                    } else if (event.actionMasked == MotionEvent.ACTION_UP) view.performClick()
                }
            }
            true
        }
    }

    fun close() {
        scope.cancel()
        hide()
    }

    private fun PhoneNext.short(context: Context): String = when (this) {
        PhoneNext.REVIEW -> label(context)
        PhoneNext.TAKE_OVER -> context.tr("接管", "Take over")
        PhoneNext.GIVE_BACK -> context.tr("交还", "Give back")
    }

    private companion object {
        const val WIDTH_DP = 112
        const val EDGE = 640
        const val FRAME_MS = 300L
        const val HIDDEN_MS = 1_000L
        /** The large view is there already, or the owner decides on something the window must not cover. */
        val ownPages = setOf("ai.alook.android.PersonalSettings", "ai.alook.android.PhoneReviewActivity")
    }
}
