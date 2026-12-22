package ai.alook.android

import android.content.Context
import android.content.Intent

internal data class PhoneFileAccess(val name: String, val folder: Boolean)
internal object PhoneControlHost {
    fun screenBallEnabled(context: Context) = context.getSharedPreferences("screen_ball", 0).getBoolean("enabled", false)
    fun setScreenBall(context: Context, enabled: Boolean) {
        context.getSharedPreferences("screen_ball", 0).edit().putBoolean("enabled", enabled).apply()
        LocalControl.connected?.updateBall()
    }
    fun ensureRunningIfEnabled(context: Context) { ScreenChats.forContext(context) }
    fun pairedDeviceId(context: Context): String? = AndroidMachine.machineId.takeIf { it.isNotEmpty() }
    fun isRunning() = PhoneControlService.current != null
    fun openPendingReview(context: Context): Boolean {
        val review = PhoneConfirmation.pending.value ?: return false
        context.startActivity(review.intent(context)); return true
    }
}
