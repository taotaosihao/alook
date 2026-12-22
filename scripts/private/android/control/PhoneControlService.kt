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
        const val STOP = "alook.phone.STOP"
        const val TAKEOVER = "alook.phone.TAKEOVER"
        const val GIVE_BACK = "alook.phone.GIVE_BACK"
        val state = MutableStateFlow<PhoneDisplayState>(PhoneDisplayState.Off)
        fun canNotify(context: Context) = context.getSystemService(NotificationManager::class.java).areNotificationsEnabled()
    }
    var display: PhoneDisplaySession? = null
        private set
    var tools: PhoneTools? = null
        private set
    private val lock = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) { LocalControl.connected?.stopListening(); stopSelf() }
    }
    override fun onCreate() {
        super.onCreate(); current = this
        registerReceiver(lock, IntentFilter(Intent.ACTION_SCREEN_OFF), RECEIVER_NOT_EXPORTED)
    }
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            STOP -> { LocalControl.connected?.stopListening(); stopSelf(); return START_NOT_STICKY }
            TAKEOVER -> display?.takeOver()
            GIVE_BACK -> display?.giveBack()
        }
        if (!canNotify(this)) { LocalControl.connected?.stopListening(); stopSelf(); return START_NOT_STICKY }
        if (display == null) {
            val virtual = getSharedPreferences("phone_display", 0).getBoolean("virtual", false)
            display = PhoneDisplaySession(this, virtual, { state.value = it; notification() }, { LocalControl.connected?.stopSession() }).also { it.start() }
            tools = PhoneTools(checkNotNull(display))
        }
        notification()
        return START_NOT_STICKY
    }
    private fun notification() {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("phone_control", "手机控制", NotificationManager.IMPORTANCE_LOW))
        fun action(label: String, value: String, code: Int) = Notification.Action.Builder(null, label,
            PendingIntent.getService(this, code, Intent(this, PhoneControlService::class.java).setAction(value), PendingIntent.FLAG_IMMUTABLE)).build()
        val builder = Notification.Builder(this, "phone_control").setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle("Alook · 手机控制已开启").setContentText(state.value.refusal ?: "可以随时停止控制")
            .setOngoing(true).addAction(action("停止控制", STOP, 1))
        state.value.handoff?.let { builder.addAction(action(if (it == PhoneDisplayState.Move.TO_MAIN) "接管到主屏" else "交还到虚拟屏", if (it == PhoneDisplayState.Move.TO_MAIN) TAKEOVER else GIVE_BACK, 2)) }
        startForeground(4101, builder.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
    }
    override fun onDestroy() {
        LocalControl.connected?.stopListening()
        display?.close(); display = null; tools = null; state.value = PhoneDisplayState.Off
        unregisterReceiver(lock); if (current === this) current = null
        super.onDestroy()
    }
    override fun onBind(intent: Intent?): IBinder? = null
}
