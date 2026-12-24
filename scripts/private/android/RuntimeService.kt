package ai.alook.android

import android.app.*
import android.content.Intent
import android.os.Build
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import org.json.JSONObject
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import org.json.JSONArray

class RuntimeService : Service() {
    companion object {
        @Volatile var inventory = ""
            private set
        @Volatile var running = false
            private set
        @Volatile var status = "已停止"
            private set
    }
    private val scope = MainScope()
    private var job: Job? = null
    @Volatile private var process: Process? = null
    private val linux by lazy { PhoneLinux(applicationContext) }
    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val mode = intent?.action ?: "start"
        val channel = "local-codex"
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(channel, "本机运行环境", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, RuntimeSettings::class.java), PendingIntent.FLAG_IMMUTABLE)
        val notification = Notification.Builder(this, channel).setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("本机运行环境").setContentText("点此查看或停止本机服务").setContentIntent(open).build()
        if (Build.VERSION.SDK_INT >= 34) startForeground(8314, notification, android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(8314, notification)
        if (job?.isActive == true) return START_NOT_STICKY
        running = true
        status = "正在准备运行环境"
        job = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                withContext(Dispatchers.IO) {
                    try {
                        runHost(mode)
                    } finally {
                        process?.let { child ->
                            if (child.isAlive) {
                                child.destroy()
                                if (!child.waitFor(7, TimeUnit.SECONDS)) linux.cancel()
                            }
                        }
                        process = null
                    }
                }
            } catch (error: Exception) {
                if (isActive) status = "未完成 · $status · ${error.message?.take(140) ?: error.javaClass.simpleName}"
            } finally {
                if (!isActive) status = "已停止"
                running = false
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    private suspend fun runHost(mode: String) {
        val account = RuntimeAccount(this)
        check(linux.installed) { "请从工作台打开 Linux 终端安装 Ubuntu" }
        if (!linux.prepared) {
            status = "首次准备 Node.js 和 Alook Daemon"
            linux.prepareDaemon()
        }
        linux.writeCertificates()
        if (mode == "install") {
            status = "正在安装 Codex CLI"
            linux.run("npm install -g @openai/codex@0.173.0 --no-audit --no-fund && codex --version")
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
            status = linux.run("node -v; python3 -V; alook daemon list; if command -v codex >/dev/null; then codex --version; fi").trim()
            return
        }
        status = "连接原 Android Machine"
        withContext(Dispatchers.Main) { AndroidMachine.resume(this@RuntimeService) }
        val session = withTimeoutOrNull(15000) { AndroidMachine.deviceFiles.first { it?.current() == true } }
        checkNotNull(session) { "请先在本机连接与状态中连接手机" }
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
            child.inputStream.bufferedReader().useLines { lines ->
                for (line in lines) {
                    ensureActive()
                    if (!line.startsWith("@alook ")) continue
                    val frame = JSONObject(line.removePrefix("@alook "))
                    check(AndroidMachine.sendRuntime(session, frame, receive)) { "手机连接已断开" }
                    if (frame.optString("type") == "ready") {
                        inventory = linuxInventory(frame.getJSONArray("runtimeReport"))
                        status = "已上报至原 Android Machine"
                    }
                }
            }
            val exit = child.waitFor()
            status = "Linux 服务已退出 · $exit"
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
        if (process == null) linux.cancel() else process?.destroy()
        super.onDestroy()
    }
}

internal fun linuxInventory(items: JSONArray): String =
    (0 until items.length()).map { items.getJSONObject(it) }
        .filter { it.optString("status") == "healthy" }
        .joinToString("\n") { it.optString("version").ifBlank { it.getString("id") } }
        .ifBlank { "尚未检测到 Agent CLI" }
