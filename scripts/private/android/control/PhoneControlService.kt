package ai.alook.android

import android.app.*
import android.content.*
import android.content.pm.ServiceInfo
import android.os.IBinder
import kotlinx.coroutines.flow.MutableStateFlow

internal class PhoneControlService : Service() {
    companion object {
        var current: PhoneControlService? = null
            private set
        const val STOP_PREVIEW = "alook.phone.STOP_PREVIEW"
        const val STOP = "alook.phone.STOP"
        const val TAKEOVER = "alook.phone.TAKEOVER"
        const val GIVE_BACK = "alook.phone.GIVE_BACK"
        val state = MutableStateFlow<PhoneDisplayState>(PhoneDisplayState.Off)
        fun canNotify(context: Context) = context.getSystemService(NotificationManager::class.java).areNotificationsEnabled()
    }
    val preview = PhonePreview()
    fun sharePreview(enabled: Boolean) {
        preview.setSharing(enabled)
        notification()
    }
    var display: PhoneDisplaySession? = null
        private set
    var tools: PhoneTools? = null
        private set
    override fun attachBaseContext(base: Context) = super.attachBaseContext(AlookLocale.wrap(base))
    override fun onCreate() {
        super.onCreate(); current = this
    }
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            STOP -> {
                getSharedPreferences("phone_control", MODE_PRIVATE).edit().putBoolean("enabled", false).apply()
                LocalControl.connected?.stopRemoteControl()
                stopSelf()
                return START_NOT_STICKY
            }
            STOP_PREVIEW -> {
                if (display == null) stopSelf() else sharePreview(false)
                return START_NOT_STICKY
            }
            TAKEOVER -> display?.takeOver()
            GIVE_BACK -> display?.giveBack()
        }
        if (display == null) startDisplay()
        notification()
        return START_NOT_STICKY
    }
    private fun startDisplay() {
        lateinit var session: PhoneDisplaySession
        session = PhoneDisplaySession(this, PhoneControlHost.virtualDisplay(this), {
            if (display === session) {
                // A takeover or a page for the owner only hides the picture. Sharing goes on after it.
                if (it !is PhoneDisplayState.Virtual && it !is PhoneDisplayState.Manual) preview.setSharing(false)
                state.value = it
                notification()
            }
        }, { if (display === session) LocalControl.connected?.stopSession() })
        display = session
        tools = PhoneTools(session)
        session.start()
    }
    fun restartDisplay() {
        val previous = display ?: return
        LocalControl.connected?.stopSession()
        preview.setSharing(false)
        display = null
        previous.close()
        startDisplay()
    }
    private fun notification() {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("phone_control", tr("手机控制", "Phone control"), NotificationManager.IMPORTANCE_LOW))
        fun action(label: String, value: String, code: Int) = Notification.Action.Builder(null, label,
            PendingIntent.getService(this, code, Intent(this, PhoneControlService::class.java).setAction(value), PendingIntent.FLAG_IMMUTABLE)).build()
        val builder = Notification.Builder(this, "phone_control").setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle(tr("Alook · 手机控制已开启", "Alook · Phone control is on"))
            .setContentText(displayMessage(state.value)?.let(::getString) ?: tr("可以随时停止控制", "You can stop control at any time"))
            .setContentIntent(PendingIntent.getActivity(this, 5, PersonalSettings.intent(this,
                if (state.value == PhoneDisplayState.Main) PersonalSettings.Page.CONTROL else PersonalSettings.Page.PREVIEW)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            .setOngoing(true).addAction(action(tr("停止控制", "Stop control"), STOP, 1))
        if (preview.sharing) builder.setContentText(tr("正在向本人桌面共享手机画面", "Sharing the phone screen with your desktop"))
            .addAction(action(tr("停止共享", "Stop sharing"), STOP_PREVIEW, 3))
        state.value.handoff?.let { builder.addAction(action(if (it == PhoneDisplayState.Move.TO_MAIN) tr("接管到主屏", "Take over") else tr("交还到虚拟屏", "Give back"), if (it == PhoneDisplayState.Move.TO_MAIN) TAKEOVER else GIVE_BACK, 2)) }
        if (android.os.Build.VERSION.SDK_INT >= 34) startForeground(4101, builder.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(4101, builder.build())
    }
    override fun onDestroy() {
        preview.close()
        PhoneSteps.clear()
        display?.close(); display = null; tools = null; state.value = PhoneDisplayState.Off
        if (current === this) current = null
        super.onDestroy()
    }
    override fun onBind(intent: Intent?): IBinder? = null
}
