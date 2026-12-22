package ai.alook.android

import android.app.*
import android.content.*
import android.content.pm.ServiceInfo
import android.os.*

internal class PhoneRuleService : Service() {
    companion object { var engine: PhoneRuleEngine? = null; private set }
    private val handler = Handler(Looper.getMainLooper())
    private var timersEnabled = false
    private val tick = object : Runnable {
        override fun run() {
            if (!timersEnabled) return
            engine?.tick()
            scheduleTick()
        }
    }
    private fun scheduleTick() {
        handler.removeCallbacks(tick)
        if (timersEnabled) handler.postDelayed(tick, 60_000L - System.currentTimeMillis() % 60_000L)
    }
    override fun onCreate() {
        super.onCreate()
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel("phone_rules", "手机规则", NotificationManager.IMPORTANCE_LOW))
        val stop = PendingIntent.getService(this, 0, Intent(this, PhoneRuleService::class.java).setAction("stop"), PendingIntent.FLAG_IMMUTABLE)
        startForeground(4103, Notification.Builder(this, "phone_rules").setSmallIcon(android.R.drawable.ic_popup_sync).setContentTitle("Alook · 手机规则运行中").setContentText("仅在本机匹配事件，可随时停止").addAction(Notification.Action.Builder(null, "停止规则", stop).build()).setOngoing(true).build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        engine = PhoneRuleEngine(application) { enabled ->
            handler.post { timersEnabled = enabled; scheduleTick() }
        }
        engine?.refresh()
    }
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == "stop") { getSharedPreferences("phone_rules", 0).edit().putBoolean("enabled", false).apply(); stopSelf() }
        else { getSharedPreferences("phone_rules", 0).edit().putBoolean("enabled", true).apply(); engine?.refresh() }
        return START_NOT_STICKY
    }
    override fun onDestroy() { timersEnabled = false; handler.removeCallbacksAndMessages(null); engine?.close(); engine = null; super.onDestroy() }
    override fun onBind(intent: Intent?): IBinder? = null
}
