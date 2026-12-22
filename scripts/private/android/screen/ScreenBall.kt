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
import android.view.Display
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowInsets
import android.view.WindowManager
import android.view.accessibility.AccessibilityWindowInfo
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
import kotlin.math.abs

data class ScreenCapture(val source: String, val text: String, val jpeg: ByteArray?, val requestedImage: Boolean)

enum class ScreenTaskPhase { Approval, Waiting, Running, Done, Stopped, Failed }

data class ScreenTaskStatus(val teamId: String, val sessionId: String, val phase: ScreenTaskPhase)

interface ScreenChatHost {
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

internal fun screenExcerpt(elements: Collection<Element>): String = elements.asSequence()
    .map { it.text.ifBlank { it.description }.trim() }
    .filter { it.isNotEmpty() }.distinct().joinToString("\n") { it.take(8000) }.take(8000)
    .dropLastWhile { it.isHighSurrogate() }

internal data class ScreenContent(val text: String, val image: ByteArray?)
internal suspend fun screenContent(
    withImage: Boolean,
    read: suspend () -> String,
    recognize: suspend (ByteArray) -> String = ::recognizeScreen,
    screenshot: suspend () -> ByteArray?,
): ScreenContent? {
    val text = try {
        read()
    } catch (e: CancellationException) {
        throw e
    } catch (_: RuntimeException) {
        ""
    }
    val sparse = text.lineSequence().count { it.isNotBlank() } < OCR_SPARSE_TEXT_COUNT
    val image = if (withImage || sparse) try {
        screenshot()
    } catch (e: CancellationException) {
        throw e
    } catch (_: RuntimeException) {
        null
    } else null
    val recognized = if (sparse && image != null) try {
        recognize(image).trim().take(8000).dropLastWhile { it.isHighSurrogate() }
    } catch (e: CancellationException) {
        throw e
    } catch (_: RuntimeException) {
        ""
    } else ""
    val merged = listOf(text, recognized).filter { it.isNotBlank() }.distinct().joinToString("\n").take(8000)
    if (merged.isBlank() && image == null) return null
    return ScreenContent(merged, if (withImage) image else null)
}

internal class DockRange(width: Int, height: Int, handleWidth: Int, handleHeight: Int) {
    val horizontal = (width - handleWidth).coerceAtLeast(0)
    val vertical = (height - handleHeight).coerceAtLeast(0)
    fun top(fraction: Float) = (fraction.coerceIn(0f, 1f) * vertical).toInt()
    fun fraction(y: Int) = y.coerceIn(0, vertical).toFloat() / vertical.coerceAtLeast(1)
    fun dockLeft(fromLeft: Boolean, inward: Int) = if (inward > horizontal / 2) !fromLeft else fromLeft
}
internal class ScreenBall(private val service: LocalControl) {
    private val host = ScreenChats.forContext(service)
    private val wm = service.getSystemService(WindowManager::class.java)
    private val keyguard = service.getSystemService(KeyguardManager::class.java)
    private val prefs = service.getSharedPreferences("screen_ball", Context.MODE_PRIVATE)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private fun dp(value: Int) = (value * service.resources.displayMetrics.density).toInt()
    private val fitInsets = WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()
    private val params = overlay(dp(14), dp(64))
    private val grip = GradientDrawable().apply {
        cornerRadius = dp(4).toFloat()
        setStroke(dp(1), 0xCCFFFFFF.toInt())
    }
    private val handle = View(service).apply {
        background = android.graphics.drawable.InsetDrawable(grip, dp(3), dp(6), dp(3), dp(6))
        contentDescription = service.getString(R.string.pc_ball_title)
        systemGestureExclusionRects = listOf(Rect(0, 0, params.width, params.height))
    }
    private val capsuleParams = overlay(WindowManager.LayoutParams.WRAP_CONTENT, dp(48))
    private val capsule = TextView(service).apply {
        gravity = Gravity.CENTER
        setSingleLine()
        ellipsize = TextUtils.TruncateAt.END
        textSize = 13f
        setTextColor(0xFFFFFFFF.toInt())
        setPadding(dp(12), 0, dp(12), 0)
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
    private val collapse = Runnable { capsule.visibility = View.GONE }
    private val screenEvents = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            screenAvailable.value = intent.action != Intent.ACTION_SCREEN_OFF && !keyguard.isKeyguardLocked
        }
    }

    private fun overlay(width: Int, height: Int) = WindowManager.LayoutParams(
        width, height, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
        PixelFormat.TRANSLUCENT,
    ).apply {
        setFitInsetsTypes(fitInsets)
        setFitInsetsIgnoringVisibility(true)
    }

    private fun dockRange(): DockRange {
        val metrics = wm.currentWindowMetrics
        val insets = metrics.windowInsets.getInsetsIgnoringVisibility(fitInsets)
        return DockRange(
            metrics.bounds.width() - insets.left - insets.right,
            metrics.bounds.height() - insets.top - insets.bottom,
            params.width, params.height,
        )
    }

    private fun canShow() = scope.isActive && screenAvailable.value && !keyguard.isKeyguardLocked &&
        !appVisible.value && !host.screenChatVisible.value

    @android.annotation.SuppressLint("RtlHardcoded")
    fun place() {
        val range = dockRange()
        params.gravity = Gravity.TOP or if (prefs.getBoolean("left", false)) Gravity.LEFT else Gravity.RIGHT
        params.x = 0
        params.y = range.top(prefs.getFloat("top", 0.35f))
        if (handle.isAttachedToWindow) wm.updateViewLayout(handle, params)
        capsuleParams.gravity = params.gravity
        capsuleParams.x = params.width + dp(4)
        capsuleParams.y = params.y + (params.height - capsuleParams.height) / 2
        capsule.maxWidth = minOf(dp(230), (range.horizontal - dp(24)).coerceAtLeast(1))
        if (capsule.isAttachedToWindow) wm.updateViewLayout(capsule, capsuleParams)
    }

    private fun render() {
        val visible = canShow()
        val review = PhoneConfirmation.pending.value
        val phase = task?.phase
        val label = when {
            review != null && review.id != reviewOpened -> R.string.pc_ball_phone_review
            review != null -> null
            showProgress -> R.string.pc_ball_reading
            else -> phase?.label()
        }
        handle.visibility = if (visible) View.VISIBLE else View.GONE
        handle.alpha = if (dragging || capturing || label != null) 1f else 0.7f
        if (!visible || dragging || label == null) {
            capsule.removeCallbacks(collapse)
            capsule.visibility = View.GONE
            lastLabel = null
            grip.setColor(0xFF40435B.toInt())
        } else if (label != lastLabel) {
            lastLabel = label
            capsule.setText(label)
            capsule.visibility = View.VISIBLE
            capsule.removeCallbacks(collapse)
            if (label != R.string.pc_ball_reading) capsule.postDelayed(collapse, 3_000)
            val color = when {
                review != null || phase == ScreenTaskPhase.Approval || phase == ScreenTaskPhase.Waiting -> 0xFF754413.toInt()
                phase == ScreenTaskPhase.Failed -> 0xFF862F33.toInt()
                phase == ScreenTaskPhase.Done -> 0xFF276344.toInt()
                else -> 0xFF27324B.toInt()
            }
            grip.setColor(color)
            val pill = GradientDrawable().apply { cornerRadius = dp(18).toFloat(); setColor(color) }
            capsule.background = android.graphics.drawable.InsetDrawable(pill, 0, dp(6), 0, dp(6))
            capsule.setPadding(dp(12), 0, dp(12), 0)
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
        handle.setOnClickListener { capture(false) }
        handle.setOnLongClickListener {
            if (!canShow() || capturing) return@setOnLongClickListener false
            host.openScreenChat(null, voice = true)
            true
        }
        val gestures = GestureDetector(service, object : GestureDetector.SimpleOnGestureListener() {
            override fun onDown(event: MotionEvent) = true
            override fun onSingleTapConfirmed(event: MotionEvent) = handle.performClick()
            override fun onDoubleTapEvent(event: MotionEvent): Boolean {
                if (event.actionMasked == MotionEvent.ACTION_UP) capture(true)
                return true
            }
            override fun onLongPress(event: MotionEvent) { handle.performLongClick() }
        })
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
                render()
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
        service.unregisterReceiver(screenEvents)
        if (capsule.parent != null) wm.removeViewImmediate(capsule)
        if (handle.parent != null) wm.removeViewImmediate(handle)
    }

    private fun activeWindow(): AccessibilityWindowInfo? {
        service.clearCache()
        val active = service.windowsOnAllDisplays[Display.DEFAULT_DISPLAY].orEmpty().firstOrNull { it.isActive }
        return active?.takeIf { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
    }

    private fun capture(withImage: Boolean) {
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
                if (window == null || root == null || source == null || source == service.packageName) {
                    if (canShow()) host.openScreenChat(null)
                    return@launch
                }
                val content = screenContent(
                    withImage,
                    read = { screenExcerpt(capture(root, StableIds()).elements.values) },
                    screenshot = { if (Build.VERSION.SDK_INT >= 34) windowJpeg(service, window.id) else null },
                )
                val now = activeWindow()
                if (canShow() && now?.id == window.id && now.root?.packageName?.toString() == source) {
                    host.openScreenChat(ScreenCapture(source, content?.text.orEmpty(), content?.image, withImage))
                } else if (canShow()) {
                    host.openScreenChat(null)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: RuntimeException) {
                if (canShow()) host.openScreenChat(null)
            } finally {
                loading.cancel()
                showProgress = false
                capturing = false
                render()
            }
        }
    }
}
