package ai.alook.android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class PhoneRuleBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action !in listOf(Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED)) return
        if (context.getSharedPreferences("phone_rules", 0).getBoolean("enabled", false) && PhoneControlService.canNotify(context)) {
            runCatching { context.startForegroundService(Intent(context, PhoneRuleService::class.java)) }
        }
    }
}
