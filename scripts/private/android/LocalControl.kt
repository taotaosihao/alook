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
    private val calls = PhoneCalls()
    var foregroundActivity = ""
        private set

    @Volatile var remoteControlEnabled = false
        private set

    override fun onServiceConnected() {
        connected = this
        ScreenChats.forContext(this)
        updateBall()
        if (getSharedPreferences("phone_control", MODE_PRIVATE).getBoolean("enabled", false)) {
            setRemoteControl(true)
        }
    }

    internal fun updateBall() {
        ball?.close()
        ball = null
        if (PhoneControlHost.screenBallEnabled(this)) ball = ScreenBall(this).also { it.show() }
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
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event != null) {
            if (event.displayId == Display.DEFAULT_DISPLAY && event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
                foregroundActivity = event.className?.toString().orEmpty()
            }
            PhoneEvents.appWindowChanged(this, event)
        }
    }

    override fun onInterrupt() = stopRemoteControl()

    override fun onDestroy() {
        stopRemoteControl(persist = false)
        scope.cancel()
        ball?.close()
        ball = null
        PhoneEvents.appWindowUnavailable()
        if (connected === this) connected = null
        super.onDestroy()
    }

    fun stopSession() {
        PhoneConfirmation.pending.value?.answer?.complete(false)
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
        remoteControlEnabled = true
        startForegroundService(Intent(this, PhoneControlService::class.java))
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

    internal fun begin(command: String) {
        requirePhoneUnlocked(this)
        scope.launch {
            val parts = command.split(' ')
            when (parts.first()) {
                "back" -> performGlobalAction(GLOBAL_ACTION_BACK)
                "home" -> performGlobalAction(GLOBAL_ACTION_HOME)
                "tap", "swipe" -> {
                    val values = parts.drop(1).map { it.toFloat() }
                    require(values.all { it >= 0 })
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
                "screenshot" -> if (Build.VERSION.SDK_INT >= 34) rootInActiveWindow?.let { root ->
                    val bytes = windowJpeg(this@LocalControl, root.windowId)
                    ScreenChats.openScreenChat(ScreenCapture(root.packageName.toString(), "", bytes, true))
                }
            }
        }
    }
}
