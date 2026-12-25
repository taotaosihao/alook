package ai.alook.android

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import org.json.JSONObject

private const val DEVICE_FILE_NOTICE = 114
private const val DEVICE_FILE_CHANNEL = "device_files"

/** Shown when another device sends a file here while the phone is connected. */
internal fun notifyDeviceFile(context: Context, frame: JSONObject) {
    val manager = context.getSystemService(NotificationManager::class.java)
    if (!manager.areNotificationsEnabled()) return
    val name = frame.optString("name")
    if (!validPhoneTransferName(name)) return
    val source = frame.optString("sourceName").take(80)
    val localized = AlookLocale.wrap(context)
    manager.createNotificationChannel(
        NotificationChannel(DEVICE_FILE_CHANNEL, localized.tr("收到的文件", "Received files"), NotificationManager.IMPORTANCE_DEFAULT),
    )
    val open = PendingIntent.getActivity(
        context, DEVICE_FILE_NOTICE, Intent(context, PhoneInbox::class.java), PendingIntent.FLAG_IMMUTABLE,
    )
    manager.notify(
        DEVICE_FILE_NOTICE,
        NotificationCompat.Builder(context, DEVICE_FILE_CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle(name)
            .setContentText(localized.tr("来自 $source，点按查看", "From $source. Tap to view"))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build(),
    )
}

internal fun clearDeviceFileNotice(context: Context) {
    context.getSystemService(NotificationManager::class.java).cancel(DEVICE_FILE_NOTICE)
}
