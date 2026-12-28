package ai.alook.android

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.text.TextUtils
import android.util.TypedValue
import android.view.Display
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.edit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.math.abs

/** [reading] means the text is still being recognized and will arrive through [ScreenChats.late]. */
internal class ScreenCapture(
    val context: ScreenContext?,
    val jpeg: ByteArray? = null,
    val window: Int = -1,
    val id: Long = 0,
    val reading: Boolean = false,
)

enum class ScreenTaskPhase { Approval, Waiting, Running, Done, Stopped, Failed }

data class ScreenTaskStatus(val teamId: String, val sessionId: String, val phase: ScreenTaskPhase)

internal interface ScreenChatHost {
    val screenChatVisible: StateFlow<Boolean>
    fun screenTaskStatuses(): Flow<ScreenTaskStatus?>
    fun openScreenChat(capture: ScreenCapture?, voice: Boolean = false)
    fun openScreenConversation(teamId: String, sessionId: String)
}

fun ScreenTaskPhase.label(): Int = when (this) {
    ScreenTaskPhase.Approval -> R.string.pc_ball_approval
    ScreenTaskPhase.Waiting -> R.string.pc_ball_waiting
    ScreenTaskPhase.Running -> R.string.pc_ball_running
    ScreenTaskPhase.Done -> R.string.pc_ball_done
    ScreenTaskPhase.Stopped -> R.string.pc_ball_stopped
    ScreenTaskPhase.Failed -> R.string.pc_ball_failed
}

internal fun screenBallTone(reviewPending: Boolean, reading: Boolean, phase: ScreenTaskPhase?): AlookTone = when {
    reviewPending || phase == ScreenTaskPhase.Approval || phase == ScreenTaskPhase.Waiting -> AlookTone.WARNING
    phase == ScreenTaskPhase.Failed -> AlookTone.DANGER
    phase == ScreenTaskPhase.Done -> AlookTone.SUCCESS
    reading || phase == ScreenTaskPhase.Running -> AlookTone.ACTIVE
    else -> AlookTone.NEUTRAL
}

internal suspend fun recognizedText(
    screenshot: suspend () -> ByteArray?,
    recognize: suspend (ByteArray) -> String = ::recognizeScreen,
): String = try {
    screenshot()?.let { bounded(recognize(it).trim()) }.orEmpty()
} catch (e: CancellationException) {
    throw e
} catch (_: RuntimeException) {
    ""
}

internal class DockRange(width: Int, height: Int, handleWidth: Int, handleHeight: Int) {
    val horizontal = (width - handleWidth).coerceAtLeast(0)
    val vertical = (height - handleHeight).coerceAtLeast(0)
    fun top(fraction: Float) = (fraction.coerceIn(0f, 1f) * vertical).toInt()
    fun fraction(y: Int) = y.coerceIn(0, vertical).toFloat() / vertical.coerceAtLeast(1)
    fun dockLeft(fromLeft: Boolean, inward: Int) = if (inward > horizontal / 2) !fromLeft else fromLeft
}

private val overlayInsets get() = WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()

/** A window over other apps that never takes the keyboard. */
internal fun overlay(width: Int, height: Int) = WindowManager.LayoutParams(
    width, height, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
    PixelFormat.TRANSLUCENT,
).apply {
    setFitInsetsTypes(overlayInsets)
    setFitInsetsIgnoringVisibility(true)
}

internal fun WindowManager.dockRange(width: Int, height: Int): DockRange {
    val metrics = currentWindowMetrics
    val insets = metrics.windowInsets.getInsetsIgnoringVisibility(overlayInsets)
    return DockRange(
        metrics.bounds.width() - insets.left - insets.right, metrics.bounds.height() - insets.top - insets.bottom, width, height,
    )
}

internal class ScreenBall(private val service: LocalControl) {
    private val host = ScreenChats.forContext(service)
    private val wm = service.getSystemService(WindowManager::class.java)
    private val keyguard = service.getSystemService(KeyguardManager::class.java)
    private val prefs = service.getSharedPreferences("screen_ball", Context.MODE_PRIVATE)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private fun dp(value: Int) = service.dp(value)
    private fun dpF(value: Float) = service.dpF(value)
    /** The touch window is wider than the visible strip so the strip can stay slim. */
    private val params = overlay(dp(44), dp(68))
    private val stripWidth = dp(18)
    private val handleSurface = GradientDrawable()
    private val gripBar = GradientDrawable().apply { cornerRadius = dpF(2f) }
    private val statusDot = GradientDrawable().apply { shape = GradientDrawable.OVAL }
    private val statusDotView = View(service).apply {
        background = statusDot
        visibility = View.GONE
        layoutParams = LinearLayout.LayoutParams(dp(5), dp(5)).apply {
            bottomMargin = dp(4)
        }
    }
    private val gripBarView = View(service).apply {
        background = gripBar
        layoutParams = LinearLayout.LayoutParams(dp(3), dp(22))
    }
    private val strip = FrameLayout(service).apply {
        background = handleSurface
        elevation = dpF(3f)
    }
    private val handle = FrameLayout(service).apply {
        contentDescription = service.getString(R.string.pc_ball_title)
        systemGestureExclusionRects = listOf(Rect(0, 0, params.width, params.height))
        val stack = LinearLayout(service).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            addView(statusDotView)
            addView(gripBarView)
        }
        strip.addView(stack, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
        addView(strip, FrameLayout.LayoutParams(stripWidth, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    private val capsuleParams = overlay(WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT)
    private val capsuleBg = GradientDrawable()
    private val capsuleDot = AlookUi.dot(service, 6, 0).apply {
        (layoutParams as LinearLayout.LayoutParams).marginEnd = dp(8)
    }
    private val capsuleLabel = TextView(service).apply {
        setSingleLine()
        ellipsize = TextUtils.TruncateAt.END
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        typeface = AlookUi.mediumTypeface
    }
    private val capsuleChevron = TextView(service).apply {
        text = "›"
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            marginStart = dp(6)
        }
    }
    private val capsule = LinearLayout(service).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        background = capsuleBg
        elevation = dpF(4f)
        minimumHeight = dp(38)
        setPadding(dp(12), dp(8), dp(12), dp(8))
        addView(capsuleDot)
        addView(capsuleLabel, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        addView(capsuleChevron)
        visibility = View.GONE
    }

    private val appVisible = MutableStateFlow(false)
    private val screenAvailable = MutableStateFlow(!keyguard.isKeyguardLocked)
    private var task: ScreenTaskStatus? = null
    private var reviewOpened: String? = null
    private var capturing = false
    private var showProgress = false
    private var dragging = false
    private var lastLabel: Int? = null
    private val collapse = Runnable { hideCapsule() }
    private val screenEvents = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            screenAvailable.value = intent.action != Intent.ACTION_SCREEN_OFF && !keyguard.isKeyguardLocked
        }
    }

    private fun dockRange() = wm.dockRange(params.width, params.height)

    private fun canShow() = scope.isActive && screenAvailable.value && !keyguard.isKeyguardLocked &&
        !appVisible.value && !host.screenChatVisible.value

    private fun updateHandleShape(left: Boolean, floating: Boolean) {
        val r = dpF(10f)
        handleSurface.cornerRadii = when {
            floating -> floatArrayOf(r, r, r, r, r, r, r, r)
            left -> floatArrayOf(0f, 0f, r, r, r, r, 0f, 0f)
            else -> floatArrayOf(r, r, 0f, 0f, 0f, 0f, r, r)
        }
    }

    private fun showCapsuleAnimated(left: Boolean) {
        capsule.animate().cancel()
        capsule.visibility = View.VISIBLE
        if (!service.animationsEnabled()) {
            capsule.alpha = 1f
            capsule.translationX = 0f
            return
        }
        capsule.alpha = 0f
        capsule.translationX = if (left) -dpF(8f) else dpF(8f)
        capsule.animate()
            .alpha(1f)
            .translationX(0f)
            .setDuration(180L)
            .setInterpolator(DecelerateInterpolator())
            .start()
    }

    private fun hideCapsule() {
        capsule.animate().cancel()
        if (capsule.visibility != View.VISIBLE) return
        if (!service.animationsEnabled()) {
            capsule.visibility = View.GONE
            return
        }
        capsule.animate()
            .alpha(0f)
            .setDuration(140L)
            .withEndAction {
                capsule.visibility = View.GONE
                capsule.alpha = 1f
            }
            .start()
    }

    @android.annotation.SuppressLint("RtlHardcoded")
    fun place() {
        val range = dockRange()
        val left = prefs.getBoolean("left", false)
        params.gravity = Gravity.TOP or if (left) Gravity.LEFT else Gravity.RIGHT
        params.x = 0
        params.y = range.top(prefs.getFloat("top", 0.35f))
        updateHandleShape(left, floating = dragging)
        strip.layoutParams = (strip.layoutParams as FrameLayout.LayoutParams).apply {
            gravity = if (left) Gravity.LEFT else Gravity.RIGHT
        }
        if (handle.isAttachedToWindow) wm.updateViewLayout(handle, params)
        capsuleParams.gravity = params.gravity
        capsuleParams.x = stripWidth + dp(8)
        capsuleParams.y = params.y + (params.height - dp(38)) / 2
        capsuleLabel.maxWidth = minOf(dp(200), (range.horizontal - dp(64)).coerceAtLeast(1))
        if (capsule.isAttachedToWindow) wm.updateViewLayout(capsule, capsuleParams)
        render()
    }

    private fun render() {
        val palette = service.alookPalette()
        val visible = canShow()
        val left = prefs.getBoolean("left", false)
        val review = PhoneConfirmation.pending.value
        val phase = task?.phase
        val tone = screenBallTone(review != null, showProgress || capturing, phase)
        val label = when {
            review != null && review.id != reviewOpened -> R.string.pc_ball_phone_review
            review != null -> null
            showProgress -> R.string.pc_ball_reading
            else -> phase?.label()
        }
        handle.visibility = if (visible) View.VISIBLE else View.GONE
        handle.alpha = if (dragging || capturing || label != null || tone != AlookTone.NEUTRAL) 1f else 0.86f
        updateHandleShape(left, floating = dragging)

        val borderColor = if (tone == AlookTone.NEUTRAL) palette.border else palette.toneDot(tone)
        handleSurface.setColor(palette.card)
        handleSurface.setStroke(dp(1).coerceAtLeast(1), borderColor)

        val showDot = tone != AlookTone.NEUTRAL
        statusDotView.visibility = if (showDot) View.VISIBLE else View.GONE
        if (showDot) statusDot.setColor(palette.toneDot(tone))
        gripBar.setColor(if (showDot) palette.toneDot(tone) else palette.mutedForeground)

        if (!visible || dragging || label == null) {
            capsule.removeCallbacks(collapse)
            capsule.animate().cancel()
            capsule.visibility = View.GONE
            lastLabel = null
        } else if (label != lastLabel) {
            lastLabel = label
            capsuleLabel.setText(label)
            capsuleLabel.setTextColor(palette.foreground)
            capsuleChevron.setTextColor(palette.mutedForeground)
            capsuleChevron.visibility = if (label == R.string.pc_ball_reading) View.GONE else View.VISIBLE
            AlookUi.updateDot(capsuleDot, palette.toneDot(tone))
            capsuleBg.cornerRadius = dpF(19f)
            capsuleBg.setColor(palette.card)
            capsuleBg.setStroke(dp(1).coerceAtLeast(1), borderColor)
            capsule.removeCallbacks(collapse)
            showCapsuleAnimated(left)
            if (label != R.string.pc_ball_reading) capsule.postDelayed(collapse, 3_500)
        }
    }

    @android.annotation.SuppressLint("ClickableViewAccessibility")
    fun show() {
        place()
        val slop = ViewConfiguration.get(service).scaledTouchSlop
        var downX = 0f
        var downY = 0f
        var fromLeft = false
        var y = 0
        handle.setOnClickListener { capture() }
        handle.setOnLongClickListener {
            if (!canShow() || capturing) return@setOnLongClickListener false
            host.openScreenChat(null, voice = true)
            true
        }
        val gestures = GestureDetector(service, object : GestureDetector.SimpleOnGestureListener() {
            override fun onDown(event: MotionEvent) = true
            override fun onSingleTapUp(event: MotionEvent) = handle.performClick()
            override fun onLongPress(event: MotionEvent) { handle.performLongClick() }
        }).apply { setOnDoubleTapListener(null) }
        handle.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.rawX
                    downY = event.rawY
                    fromLeft = prefs.getBoolean("left", false)
                    y = params.y
                    dragging = false
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - downX
                    val dy = event.rawY - downY
                    if (!dragging && (abs(dx) > slop || abs(dy) > slop)) {
                        dragging = true
                        val cancel = MotionEvent.obtain(event)
                        try { cancel.action = MotionEvent.ACTION_CANCEL; gestures.onTouchEvent(cancel) }
                        finally { cancel.recycle() }
                        render()
                    }
                    if (dragging) {
                        val range = dockRange()
                        params.x = (if (fromLeft) dx else -dx).toInt().coerceIn(0, range.horizontal)
                        params.y = (y + dy.toInt()).coerceIn(0, range.vertical)
                        wm.updateViewLayout(handle, params)
                    }
                }
            }
            if (!dragging) gestures.onTouchEvent(event)
            if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) {
                if (dragging && event.actionMasked == MotionEvent.ACTION_UP) {
                    val range = dockRange()
                    prefs.edit {
                        putBoolean("left", range.dockLeft(fromLeft, params.x))
                        putFloat("top", range.fraction(params.y))
                    }
                }
                dragging = false
                place()
            }
            true
        }
        capsule.setOnClickListener {
            if (!canShow() || capturing) return@setOnClickListener
            val review = PhoneConfirmation.pending.value
            if (review != null) {
                if (PhoneControlHost.openPendingReview(service)) reviewOpened = review.id
                render()
            } else {
                task?.let { host.openScreenConversation(it.teamId, it.sessionId) }
            }
        }
        wm.addView(handle, params)
        wm.addView(capsule, capsuleParams)
        service.registerReceiver(screenEvents, IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_USER_PRESENT)
        }, Context.RECEIVER_NOT_EXPORTED)
        scope.launch {
            combine(appVisible, screenAvailable, host.screenChatVisible) { foreground, unlocked, chat ->
                !foreground && unlocked && !chat
            }.collectLatest { visible ->
                task = null
                render()
                if (visible) host.screenTaskStatuses().collect { status -> task = status; render() }
            }
        }
        scope.launch { PhoneConfirmation.pending.collect { render() } }
    }

    fun foreground(appVisible: Boolean) {
        this.appVisible.value = appVisible
        render()
    }

    fun close() {
        scope.cancel()
        capsule.removeCallbacks(collapse)
        capsule.animate().cancel()
        service.unregisterReceiver(screenEvents)
        if (capsule.parent != null) wm.removeViewImmediate(capsule)
        if (handle.parent != null) wm.removeViewImmediate(handle)
    }

    private fun activeWindow(): AccessibilityWindowInfo? {
        service.clearCache()
        val active = service.windowsOnAllDisplays[Display.DEFAULT_DISPLAY].orEmpty().firstOrNull { it.isActive }
        return active?.takeIf { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
    }

    private fun capture() {
        if (capturing || !canShow()) return
        capturing = true
        render()
        scope.launch {
            val loading = launch {
                delay(250)
                showProgress = true
                render()
            }
            try {
                val window = activeWindow()
                val root = window?.root
                val source = root?.packageName?.toString()?.takeIf { it.isNotBlank() }
                if (source == service.packageName) return@launch host.openScreenChat(null)
                if (window == null || root == null || source == null) return@launch host.openScreenChat(ScreenCapture(null))
                val screen = withTimeoutOrNull(1500) { capture(root, StableIds()) }
                val elements = screen?.elements?.values.orEmpty()
                val app = appName(source)
                val selected = screen?.nodes?.values?.firstNotNullOfOrNull(::selectedText).orEmpty()
                val text = selected.ifEmpty { pageText(elements) }
                val sparse = selected.isEmpty() && screen?.hasPassword != true && Build.VERSION.SDK_INT >= 34 &&
                    text.lineSequence().count { it.isNotBlank() } < OCR_SPARSE_TEXT_COUNT
                val id = System.nanoTime()
                if (!canShow()) return@launch
                host.openScreenChat(ScreenCapture(
                    ScreenContext(app = app, title = pageTitle(elements, window.title?.toString().orEmpty(), app), url = pageAddress(elements), text = text),
                    window = window.id, id = id, reading = sparse,
                ))
                if (sparse) scope.launch {
                    val recognized = recognizedText({ ScreenChats.screenshot(window.id) })
                    ScreenChats.late.value = LateText(id, listOf(text, recognized).filter { it.isNotBlank() }.distinct().joinToString("\n"))
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: RuntimeException) {
                if (canShow()) host.openScreenChat(ScreenCapture(null))
            } finally {
                loading.cancel()
                showProgress = false
                capturing = false
                render()
            }
        }
    }

    private fun appName(source: String): String = runCatching {
        service.packageManager.run { getApplicationLabel(getApplicationInfo(source, 0)).toString() }
    }.getOrDefault(source.substringAfterLast('.'))

    private fun selectedText(node: AccessibilityNodeInfo): String? {
        val text = node.text ?: return null
        val start = node.textSelectionStart
        val end = node.textSelectionEnd
        return if (start in 0 until end && end <= text.length) bounded(text.substring(start, end).trim()).takeIf { it.isNotEmpty() } else null
    }
}
