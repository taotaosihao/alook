package ai.alook.android

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Path
import android.os.Build
import android.view.Display
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONObject

class LocalControl : AccessibilityService() {
    companion object {
        @Volatile var connected: LocalControl? = null
            private set
    }

    private val scope = MainScope()
    private var ball: ScreenBall? = null
    private var mini: PhoneMiniView? = null
    private var strip: CallStrip? = null
    private val calls = PhoneCalls()
    var foregroundActivity = ""
        private set

    @Volatile var remoteControlEnabled = false
        private set

    override fun onServiceConnected() {
        connected = this
        ScreenChats.forContext(this)
        updateBall()
        startMini()
        startStrip()
        if (getSharedPreferences("phone_control", MODE_PRIVATE).getBoolean("enabled", false)) {
            setRemoteControl(true)
            // After a restart the service comes back without the app, so it has to bring the connection back too.
            runCatching { AndroidMachine.resume(this) }
        }
    }

    internal fun updateBall() {
        ball?.close()
        ball = null
        if (Build.VERSION.SDK_INT >= 30 && PhoneControlHost.screenBallEnabled(this)) ball = ScreenBall(this).also { it.show() }
    }

    internal fun rootOn(displayId: Int): AccessibilityNodeInfo? {
        check(connected === this) { "accessibility_off" }
        clearCache()
        if (displayId == Display.DEFAULT_DISPLAY) return rootInActiveWindow?.takeIf { it.window?.displayId == displayId }
        return windowsOnAllDisplays[displayId]?.firstOrNull {
            it.type == AccessibilityWindowInfo.TYPE_APPLICATION && (it.isActive || it.isFocused)
        }?.root
    }

    override fun onConfigurationChanged(config: Configuration) {
        super.onConfigurationChanged(config)
        ball?.place()
        // Colors and size belong to the old configuration.
        startMini()
        startStrip()
    }

    private fun startStrip() {
        strip?.close()
        strip = CallStrip(this).also { it.start() }
    }

    private fun startMini() {
        val closed = mini?.closed == true
        mini?.close()
        mini = if (Build.VERSION.SDK_INT >= 34) PhoneMiniView(this, closed).also { it.start() } else null
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event != null) {
            if (event.displayId == Display.DEFAULT_DISPLAY && event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
                foregroundActivity = event.className?.toString().orEmpty()
            }
            PhoneEvents.appWindowChanged(this, event)
        }
    }

    // Any app can interrupt accessibility feedback, so this must not turn phone control off.
    override fun onInterrupt() = Unit

    override fun onDestroy() {
        stopRemoteControl(persist = false)
        scope.cancel()
        ball?.close()
        ball = null
        mini?.close()
        mini = null
        strip?.close()
        strip = null
        PhoneEvents.appWindowUnavailable()
        if (connected === this) connected = null
        super.onDestroy()
    }

    fun stopSession() {
        PhoneConfirmation.pending.value?.interrupt()
        ScreenChats.status.value?.takeIf {
            it.phase in setOf(ScreenTaskPhase.Running, ScreenTaskPhase.Approval, ScreenTaskPhase.Waiting)
        }?.let { ScreenChats.status.value = it.copy(phase = ScreenTaskPhase.Stopped) }
    }

    fun setRemoteControl(enabled: Boolean) {
        getSharedPreferences("phone_control", MODE_PRIVATE).edit().putBoolean("enabled", enabled).apply()
        if (!enabled) {
            stopRemoteControl(persist = false)
            return
        }
        // Android can refuse a foreground service started from the background; the choice is kept for the next connection.
        remoteControlEnabled = runCatching { startForegroundService(Intent(this, PhoneControlService::class.java)) }.isSuccess
    }

    fun stopRemoteControl(persist: Boolean = true) {
        if (persist) {
            getSharedPreferences("phone_control", MODE_PRIVATE).edit().putBoolean("enabled", false).apply()
        }
        remoteControlEnabled = false
        stopSession()
        stopService(Intent(this, PhoneControlService::class.java))
    }

    fun stopListening() = stopRemoteControl()

    internal fun executePhoneTool(command: JSONObject, onResult: (JSONObject) -> Unit) {
        val callId = command.optString("callId")
        if (callId.isNotBlank() && !calls.accept(callId)) {
            onResult(JSONObject().put("error", "duplicate_call"))
            return
        }
        val tools = PhoneControlService.current?.tools
        if (!remoteControlEnabled || tools == null) {
            onResult(JSONObject().put("error", "control_disabled"))
            return
        }
        scope.launch {
            val result = runCatching { tools.call(command) }
                .getOrElse { JSONObject().put("error", it.message ?: "tool_failed") }
            onResult(result)
        }
    }

    /** Runs a debug action from the settings page. Returns a message when the input is not usable. */
    internal fun begin(command: String): String? {
        if (getSystemService(android.app.KeyguardManager::class.java).isKeyguardLocked) return tr("请先解锁手机", "Unlock the phone first")
        val parts = command.trim().split(Regex("\\s+"))
        when (val action = parts.first()) {
            "back" -> performGlobalAction(GLOBAL_ACTION_BACK)
            "home" -> performGlobalAction(GLOBAL_ACTION_HOME)
            "tap", "swipe" -> {
                val values = debugPoints(parts.drop(1), if (action == "tap") 2 else 4)
                    ?: return if (action == "tap") tr("请输入两个数字，例如 540 1200", "Enter two numbers, e.g. 540 1200")
                    else tr("请输入四个数字，例如 540 1600 540 600", "Enter four numbers, e.g. 540 1600 540 600")
                val path = Path().apply {
                    moveTo(values[0], values[1])
                    if (values.size == 4) lineTo(values[2], values[3])
                }
                dispatchGesture(
                    GestureDescription.Builder()
                        .addStroke(GestureDescription.StrokeDescription(path, 0, if (values.size == 4) 350 else 55))
                        .build(),
                    null,
                    null,
                )
            }
            "screenshot" -> {
                val root = rootInActiveWindow ?: return tr("无法读取当前窗口", "Could not read the current window")
                scope.launch {
                    val bytes = if (Build.VERSION.SDK_INT < 34) null else try {
                        windowJpeg(this@LocalControl, root.windowId)
                    } catch (e: RuntimeException) {
                        if (e is kotlinx.coroutines.CancellationException) throw e
                        null
                    }
                    ScreenChats.openScreenChat(ScreenCapture(ScreenContext(app = root.packageName?.toString().orEmpty()), bytes, root.windowId))
                }
            }
        }
        return null
    }
}

internal fun debugPoints(parts: List<String>, count: Int): List<Float>? =
    parts.mapNotNull { it.toFloatOrNull()?.takeIf { value -> value in 0f..100_000f } }.takeIf { it.size == count && parts.size == count }
