package ai.alook.android

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent

internal data class PhoneFileAccess(val name: String, val folder: Boolean)
internal object PhoneControlHost {
    fun screenBallEnabled(context: Context) = context.getSharedPreferences("screen_ball", 0).getBoolean("enabled", false)
    fun setScreenBall(context: Context, enabled: Boolean) {
        context.getSharedPreferences("screen_ball", 0).edit().putBoolean("enabled", enabled).apply()
        LocalControl.connected?.updateBall()
    }
    /** Shows the gestures once, the first time the user meets the handle or the sheet it opens. */
    fun explainScreenBall(activity: Activity) {
        val prefs = activity.getSharedPreferences("screen_ball", 0)
        if (!screenBallEnabled(activity) || prefs.getBoolean("explained", false)) return
        AlertDialog.Builder(activity).setTitle(R.string.pc_ball_title).setMessage(R.string.pc_ball_help)
            .setPositiveButton(activity.tr("知道了", "Got it")) { _, _ -> prefs.edit().putBoolean("explained", true).apply() }
            .show()
    }

    fun displayPrefs(context: Context) = context.getSharedPreferences("phone_display", 0)
    fun virtualDisplay(context: Context) = displayPrefs(context).getBoolean("virtual", false)
    fun miniView(context: Context) = displayPrefs(context).getBoolean("mini", true)
    fun setMiniView(context: Context, enabled: Boolean) = displayPrefs(context).edit().putBoolean("mini", enabled).apply()

    /** Phone control stays on: the running session moves to the other screen after the user agrees. */
    fun setVirtualDisplay(activity: Activity, enabled: Boolean, done: () -> Unit) {
        fun apply() {
            activity.getSharedPreferences("phone_display", 0).edit().putBoolean("virtual", enabled).apply()
            PhoneControlService.current?.restartDisplay()
        }
        if (PhoneControlService.current == null) { apply(); done(); return }
        AlertDialog.Builder(activity)
            .setTitle(if (enabled) activity.tr("改用虚拟屏？", "Switch to the virtual display?") else activity.tr("改用主屏？", "Switch to the main screen?"))
            .setMessage(activity.tr("手机控制保持开启，正在执行的操作会中断。", "Phone control stays on. The action in progress is interrupted."))
            .setNegativeButton(activity.tr("取消", "Cancel"), null)
            .setPositiveButton(activity.tr("切换", "Switch")) { _, _ -> apply() }
            .setOnDismissListener { done() }
            .show()
    }

    fun ensureRunningIfEnabled(context: Context) { ScreenChats.forContext(context) }
    fun pairedDeviceId(context: Context): String? = AndroidMachine.machineId.takeIf { it.isNotEmpty() }
    fun isRunning() = PhoneControlService.current != null
    fun openPendingReview(context: Context): Boolean {
        val review = PhoneConfirmation.pending.value ?: return false
        context.startActivity(review.intent(context)); return true
    }
}
