package ai.alook.android

import android.app.*
import android.content.*
import android.content.pm.ServiceInfo
import android.os.*

internal class PhoneRuleService : Service() {
    companion object { private const val TICK = "tick"; var engine: PhoneRuleEngine? = null; private set }
    private val handler = Handler(Looper.getMainLooper())
    private var timers = emptySet<Int>()
    private val alarm by lazy {
        PendingIntent.getService(this, 1, Intent(this, PhoneRuleService::class.java).setAction(TICK), PendingIntent.FLAG_IMMUTABLE)
    }
    override fun attachBaseContext(base: Context) = super.attachBaseContext(AlookLocale.wrap(base))
    private val tick = object : Runnable {
        override fun run() {
            if (timers.isEmpty()) return
            engine?.tick()
            scheduleTick()
        }
    }
    private fun scheduleTick() {
        handler.removeCallbacks(tick)
        val alarms = getSystemService(AlarmManager::class.java)
        val now = java.time.LocalTime.now()
        val next = minutesUntilNext(timers, now.hour * 60 + now.minute)
        if (next == null) { alarms.cancel(alarm); return }
        val boundary = System.currentTimeMillis().let { it - it % 60_000L }
        handler.postDelayed(tick, boundary + 60_000L - System.currentTimeMillis())
        // The handler stops while the phone sleeps. The alarm wakes it for the next timer.
        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, boundary + next * 60_000L, alarm)
    }
    override fun onCreate() {
        super.onCreate()
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel("phone_rules", tr("手机规则", "Phone rules"), NotificationManager.IMPORTANCE_LOW))
        val stop = PendingIntent.getService(this, 0, Intent(this, PhoneRuleService::class.java).setAction("stop"), PendingIntent.FLAG_IMMUTABLE)
        val notification = Notification.Builder(this, "phone_rules").setSmallIcon(android.R.drawable.ic_popup_sync).setContentTitle(tr("Alook · 手机规则运行中", "Alook · Phone rules are running")).setContentText(tr("仅在本机匹配事件，可随时停止", "Events are matched on this phone. Stop at any time")).addAction(Notification.Action.Builder(null, tr("停止规则", "Stop rules"), stop).build()).setOngoing(true).build()
        val started = runCatching {
            if (android.os.Build.VERSION.SDK_INT >= 34) startForeground(4103, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            else startForeground(4103, notification)
        }
        // A late alarm can reach a killed process, where Android refuses a foreground start.
        if (started.isFailure) { stopSelf(); return }
        engine = PhoneRuleEngine(application) { times ->
            handler.post { timers = times; scheduleTick() }
        }
        engine?.refresh()
    }
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == TICK) { engine?.tick(); scheduleTick() }
        else if (intent?.action == "stop") { getSharedPreferences("phone_rules", 0).edit().putBoolean("enabled", false).apply(); stopSelf() }
        else { getSharedPreferences("phone_rules", 0).edit().putBoolean("enabled", true).apply(); engine?.refresh() }
        return START_NOT_STICKY
    }
    override fun onDestroy() { timers = emptySet(); getSystemService(AlarmManager::class.java).cancel(alarm); handler.removeCallbacksAndMessages(null); engine?.close(); engine = null; super.onDestroy() }
    override fun onBind(intent: Intent?): IBinder? = null
}
