package ai.alook.android

import android.app.*
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.SystemClock
import java.util.concurrent.TimeUnit
import kotlin.coroutines.coroutineContext
import kotlinx.coroutines.*
import org.json.JSONObject
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import org.json.JSONArray

class RuntimeService : Service() {
    companion object {
        private const val PREFS = "local_runtime"
        private const val KEY_AUTO_START = "auto_start"
        @Volatile var inventory = ""
            private set
        @Volatile var running = false
            private set
        @Volatile var status = "已停止"
            private set
        @Volatile var manuallyStopped = false
            private set
        @Volatile private var lastAutoStartAttemptMs = 0L

        fun autoStartEnabled(context: Context): Boolean =
            context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getBoolean(KEY_AUTO_START, true)

        fun setAutoStartEnabled(context: Context, enabled: Boolean) {
            context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit().putBoolean(KEY_AUTO_START, enabled).apply()
            if (enabled) manuallyStopped = false
        }

        fun markManuallyStopped() {
            manuallyStopped = true
        }

        fun maybeAutoStart(context: Context, bypassCooldown: Boolean = false): Boolean {
            val app = context.applicationContext
            val now = System.currentTimeMillis()
            val shouldStart = shouldAutoStartRuntime(
                autoStartEnabled = autoStartEnabled(app),
                running = running,
                manuallyStopped = manuallyStopped,
                linuxInstalled = PhoneLinux(app).installed,
                hasPairing = AndroidMachine.hasPairing(app),
                nowMs = now,
                lastAttemptMs = lastAutoStartAttemptMs,
                bypassCooldown = bypassCooldown,
            )
            if (!shouldStart) return false
            lastAutoStartAttemptMs = now
            return runCatching {
                context.startForegroundService(Intent(context, RuntimeService::class.java).setAction("start"))
            }.onFailure {
                // Android refuses this in the background. The next time the app is opened it shall not have to wait.
                lastAutoStartAttemptMs = 0L
            }.isSuccess
        }
    }
    private val scope = MainScope()
    private var job: Job? = null
    @Volatile private var process: Process? = null
    private val linux by lazy { PhoneLinux(applicationContext) }
    private val network = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = AndroidMachine.retryNow()
    }
    override fun onBind(intent: Intent?) = null

    override fun onCreate() {
        super.onCreate()
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(network)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent == null && (!autoStartEnabled(this) || manuallyStopped || !AndroidMachine.hasPairing(this) || !linux.installed)) {
            stopSelf()
            return START_NOT_STICKY
        }
        val mode = intent?.action ?: "start"
        manuallyStopped = false
        val channel = "local-codex"
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(channel, "本机运行环境", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, RuntimeSettings::class.java), PendingIntent.FLAG_IMMUTABLE)
        val notification = Notification.Builder(this, channel).setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("本机运行环境").setContentText("点此查看或停止本机服务").setContentIntent(open).build()
        if (Build.VERSION.SDK_INT >= 34) startForeground(8314, notification, android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(8314, notification)
        if (mode == "restart" && job?.isActive == true) {
            val previous = job
            running = true
            status = "正在应用新配置并重启"
            val next = scope.launch(start = CoroutineStart.LAZY) {
                previous?.cancel()
                withContext(Dispatchers.IO) {
                    process?.let { child ->
                        if (child.isAlive) {
                            child.destroy()
                            if (!child.waitFor(5, TimeUnit.SECONDS)) linux.cancel()
                        }
                    }
                }
                previous?.join()
                runManaged("start")
            }
            job = next
            next.start()
            return START_STICKY
        }
        if (job?.isActive == true) return START_STICKY
        running = true
        status = "正在准备运行环境"
        val next = scope.launch(start = CoroutineStart.LAZY) {
            runManaged(if (mode == "restart") "start" else mode)
        }
        job = next
        next.start()
        return START_STICKY
    }

    private suspend fun runManaged(mode: String) {
        try {
            withContext(Dispatchers.IO) {
                try {
                    runHost(mode)
                } finally {
                    endChild()
                }
            }
        } catch (error: Exception) {
            if (coroutineContext.isActive) status = "未完成 · $status · ${error.message?.take(140) ?: error.javaClass.simpleName}"
        } finally {
            if (job === coroutineContext[Job]) {
                if (!coroutineContext.isActive) status = "已停止"
                running = false
                stopSelf()
            }
        }
    }

    private fun endChild() {
        process?.let { child ->
            if (child.isAlive) {
                child.destroy()
                if (!child.waitFor(7, TimeUnit.SECONDS)) linux.cancel()
            }
        }
        process = null
    }

    private suspend fun runHost(mode: String) {
        val account = RuntimeAccount(this)
        check(linux.installed) { "请先打开手机工具中的终端安装 Ubuntu" }
        if (!linux.prepared) {
            status = "首次准备 Node.js 和 Alook Daemon"
            linux.prepareDaemon()
        }
        linux.writeCertificates()
        if (mode == "install") {
            status = "正在安装 Codex CLI"
            linux.run("npm install -g @openai/codex@0.173.0 --no-audit --no-fund && codex --version")
        }
        if (mode == "install-dsh") {
            status = "正在安装 DeepSeek Harness (dsh)"
            linux.run("npm install -g @deepseek-ai/dsh --no-audit --no-fund && dsh --version")
        }
        if (mode == "login") {
            status = "正在获取设备码"
            val child = linux.launchAgent(profileDir(account.root,null),listOf("codex","login","--device-auth"))
            process = child
            child.outputStream.close()
            var waiting = false
            child.inputStream.bufferedReader().useLines { lines ->
                for (line in lines) {
                    val text = line.replace(Regex("\u001B\\[[0-9;]*m"), "").trim()
                    if (waiting && text.matches(Regex("[a-zA-Z0-9-]{4,32}"))) {
                        status = "长按复制登录码 · $text"
                        waiting = false
                    }
                    if ("Enter this one-time code" in text) waiting = true
                    Regex("status (\\d{3})").find(text)?.let { status = "设备授权请求失败 · HTTP ${it.groupValues[1]}" }
                }
            }
            if (child.waitFor() == 0 && account.hasLogin(null)) {
                account.selectDevice()
                status = "登录完成"
            } else if (!status.startsWith("设备授权请求失败")) status = "登录未完成，请重试"
            return
        }
        if (mode == "check") {
            status = linux.run("node -v; python3 -V; alook daemon list; if command -v codex >/dev/null; then codex --version; fi; if command -v dsh >/dev/null; then printf 'dsh '; dsh --version; fi").trim()
            return
        }
        status = "连接原 Android Machine"
        withContext(Dispatchers.Main) { AndroidMachine.resume(this@RuntimeService) }
        val connected = keepAgentsRunning(
            connect = ::nextSession,
            isCurrent = { it.current() },
            run = { session ->
                try {
                    runAgents(account, session)
                } finally {
                    endChild()
                }
            },
            pause = { error, delayMs ->
                status = "${error?.message?.take(140) ?: status} · ${delayMs / 1000} 秒后重新启动"
                delay(delayMs)
            },
            now = SystemClock::elapsedRealtime,
        )
        if (!connected) status = "手机未连接"
        check(connected) { AndroidMachine.status }
    }

    private suspend fun nextSession(): AndroidMachine.DeviceFileSession? {
        while (true) {
            val (session, connects, paired, revoked) = withContext(Dispatchers.Main) {
                val active = AndroidMachine.deviceFiles.value?.takeIf { it.current() }
                val isPaired = AndroidMachine.hasPairing(this@RuntimeService)
                val isRevoked = AndroidMachine.status.startsWith("授权已失效") || AndroidMachine.status.startsWith("未绑定")
                if (active == null && isPaired && !isRevoked && !AndroidMachine.connects()) {
                    AndroidMachine.resume(this@RuntimeService)
                }
                arrayOf<Any?>(active, AndroidMachine.connects(), isPaired, isRevoked)
            }
            val currentSession = session as AndroidMachine.DeviceFileSession?
            if (currentSession != null) return currentSession
            if (paired != true || revoked == true) return null
            status = if (connects == true) "等待连接，连上后自动启动" else "等待重连，连上后自动启动"
            withTimeoutOrNull(5000) { AndroidMachine.deviceFiles.first { it?.current() == true } }
        }
    }

    private suspend fun runAgents(account: RuntimeAccount, session: AndroidMachine.DeviceFileSession) {
        status = "正在探测 Linux 中的 Agent"
        val endpoint = account.endpoint
        val env = if (endpoint != null) listOf("env","OPENAI_BASE_URL=${normalizeEndpoint(endpoint)}") else emptyList()
        val child = linux.launchAgent(account.home, env + listOf("sh", "-ec",
            "IFS= read -r ALOOK_MACHINE_KEY; export ALOOK_MACHINE_KEY ALOOK_PHONE_STDIO=1; exec alook daemon start --foreground --server-url https://agents.gewulogic.com --ws-url wss://agents.gewulogic.com/api/ws/community-daemon"))
        process = child
        relay(child, session)
    }

    private suspend fun relay(child: Process, session: AndroidMachine.DeviceFileSession) = coroutineScope {
        val frames = Channel<String>(128)
        val receive: (String) -> Unit = { text ->
            if (frames.trySend(text).isFailure) child.destroy()
        }
        val writer = launch {
            child.outputStream.bufferedWriter().use { pipe ->
                pipe.write(session.bearer)
                pipe.newLine()
                pipe.flush()
                for (text in frames) {
                    pipe.write(text)
                    pipe.newLine()
                    pipe.flush()
                }
            }
        }
        val monitor = launch {
            while (child.isAlive && session.current()) delay(1000)
            if (child.isAlive) child.destroy()
        }
        try {
            var lastLog = ""
            child.inputStream.bufferedReader().useLines { lines ->
                for (line in lines) {
                    ensureActive()
                    if (!line.startsWith("@alook ")) {
                        val cleaned = line.replace(Regex("\u001B\\[[0-9;]*m"), "").trim()
                        if (cleaned.isNotEmpty()) lastLog = cleaned.take(160)
                        continue
                    }
                    val frame = JSONObject(line.removePrefix("@alook "))
                    check(AndroidMachine.sendRuntime(session, frame, receive)) { "手机连接已断开" }
                    if (frame.optString("type") == "ready") {
                        inventory = linuxInventory(frame.getJSONArray("runtimeReport"))
                        status = "已上报至原 Android Machine"
                    }
                }
            }
            val exit = child.waitFor()
            status = formatLinuxExitStatus(exit, lastLog)
        } finally {
            AndroidMachine.detachRuntime(session, receive)
            frames.close()
            writer.cancel()
            monitor.cancel()
        }
    }

    override fun onDestroy() {
        if (job?.isActive == true) status = "正在停止"
        scope.cancel()
        getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(network)
        if (process == null) linux.cancel() else process?.destroy()
        super.onDestroy()
    }
}

private val RESTART_DELAYS_MS = listOf(5_000L, 30_000L, 120_000L, 300_000L)
private const val STEADY_MS = 600_000L

internal suspend fun <T : Any> keepAgentsRunning(
    connect: suspend () -> T?,
    isCurrent: (T) -> Boolean,
    run: suspend (T) -> Unit,
    pause: suspend (error: Exception?, delayMs: Long) -> Unit,
    now: () -> Long,
): Boolean {
    var stops = 0
    while (true) {
        val session = connect() ?: return false
        val startedAt = now()
        var failure: Exception? = null
        try {
            run(session)
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            failure = error
        }
        if (!isCurrent(session)) continue
        stops = if (now() - startedAt >= STEADY_MS) 1 else stops + 1
        val delayMs = RESTART_DELAYS_MS.getOrElse(stops - 1) { RESTART_DELAYS_MS.last() }
        pause(failure, delayMs)
    }
}

internal fun shouldAutoStartRuntime(
    autoStartEnabled: Boolean,
    running: Boolean,
    manuallyStopped: Boolean,
    linuxInstalled: Boolean,
    hasPairing: Boolean,
    nowMs: Long,
    lastAttemptMs: Long,
    cooldownMs: Long = 60_000L,
    bypassCooldown: Boolean = false,
): Boolean = autoStartEnabled && !running && !manuallyStopped && linuxInstalled && hasPairing &&
    (bypassCooldown || lastAttemptMs == 0L || nowMs - lastAttemptMs >= cooldownMs)

internal fun formatLinuxExitStatus(exit: Int, lastLog: String): String {
    val cleaned = lastLog.replace(Regex("\u001B\\[[0-9;]*m"), "").trim()
    val detail = if (cleaned.startsWith("{")) {
        val fromJson = runCatching { JSONObject(cleaned).optString("error").trim() }.getOrDefault("")
        fromJson.ifEmpty {
            Regex(""""error"\s*:\s*"((?:\\.|[^"\\])*)"""").find(cleaned)?.groupValues?.get(1)
                ?.replace("""\"""", "\"")?.replace("""\\""", "\\")?.trim().orEmpty()
        }.ifEmpty { cleaned }
    } else {
        cleaned
    }.take(160)
    return if (detail.isNotEmpty()) "Linux 服务已退出 · $exit · $detail" else "Linux 服务已退出 · $exit"
}

internal fun linuxInventory(items: JSONArray): String =
    (0 until items.length()).map { items.getJSONObject(it) }
        .filter { it.optString("status") == "healthy" }
        .joinToString("\n") { item ->
            val id = item.optString("id")
            val version = item.optString("version")
            when {
                version.isBlank() -> id
                id.isBlank() || version.contains(id, ignoreCase = true) -> version
                else -> "$id · $version"
            }
        }
        .ifBlank { "尚未检测到 Agent CLI" }
