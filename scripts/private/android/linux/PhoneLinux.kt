package ai.alook.android

import android.content.Context
import android.net.ConnectivityManager
import android.os.Process as AndroidProcess
import kotlinx.coroutines.*
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.InputStream
import java.nio.file.FileAlreadyExistsException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal const val UBUNTU_IMAGE = "ubuntu-base-24.04.4-base-arm64.tar.gz"
internal const val UBUNTU_SHA256 = "04207713ece899c3740823d33690441ad3a7f0ded1101aca744e2b0f37ac7ff2"
internal fun linuxArgs(root: File, work: File, args: List<String>, profile: File? = null): List<String> =
    listOf("-r", root.path) + (profile?.let { listOf("-b", "${it.path}:/opt/alook/profile") } ?: emptyList()) + listOf("-b", "/dev:/dev", "-b", "/proc:/proc", "-b", "/sys:/sys", "-b", "${work.path}:/work", "--", "/usr/bin/env", "-i", "HOME=/root", "LANG=C.UTF-8", "PATH=/opt/alook/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "TMPDIR=/tmp", "/bin/sh", "-ec", "cd /work; exec \"\$@\"", "linux") + args
internal fun linuxDns(servers: List<String>) = servers.filter { it.matches(Regex("[0-9a-fA-F:.]+")) }.distinct().joinToString("") { "nameserver $it\n" }
internal fun packageNames(text: String): List<String> = text.trim().split(Regex("\\s+")).also { require(it.isNotEmpty() && it.all { name -> name.matches(Regex("[a-z0-9][a-z0-9+.-]*")) }) }

internal fun seedLinuxFile(input: InputStream, target: File) {
    target.parentFile?.mkdirs()
    try { Files.copy(input, target.toPath()) } catch (_: FileAlreadyExistsException) {}
}

internal fun verifyLinuxArchive(input: InputStream, archive: File, expected: String, checkActive: () -> Unit = {}) {
    try {
        val digest = MessageDigest.getInstance("SHA-256"); var size = 0L
        archive.outputStream().use { out ->
            val buffer = ByteArray(65536)
            while (true) {
                checkActive(); val count = input.read(buffer); if (count < 0) break
                size += count; check(size <= 256L * 1024 * 1024)
                digest.update(buffer, 0, count); out.write(buffer, 0, count)
            }
        }
        check(digest.digest().joinToString("") { "%02x".format(it) } == expected) { "下载校验失败，原环境保留" }
    } catch (error: Throwable) { archive.delete(); throw error }
}

internal class PhoneLinux(private val context: Context) : AutoCloseable {
    companion object { private val operations = Mutex() }
    @Volatile private var download: okhttp3.Call? = null
    private val base = File(context.filesDir, "phone-linux").apply { mkdirs() }
    private val root = File(base, "ubuntu")
    val work = File(base, "work").apply { mkdirs() }
    private val launcher = File(context.applicationInfo.nativeLibraryDir, "libtawcroot.so")
    private data class LinuxProcess(val process: Process, val pid: Int, val start: String?)
    private var running: LinuxProcess? = null
    private fun processFields(pid: Int) = runCatching { File("/proc/$pid/stat").readText().substringAfterLast(") ").split(' ') }.getOrNull()
    private val lock = Any()
    val available get() = launcher.canExecute()
    val installed get() = File(root, "usr/bin/env").isFile
    val desktopInstalled get() = listOf("Xtigervnc", "tigervncpasswd", "xauth", "xterm").all { File(root, "usr/bin/$it").isFile }
    private fun seed(path: String, target: File) {
        val children = context.assets.list(path).orEmpty()
        if (children.isNotEmpty()) { target.mkdirs(); children.forEach { seed("$path/$it", File(target, it)) } }
        else context.assets.open(path).use { seedLinuxFile(it, target) }
    }
    private fun start(command: List<String>, quiet: Boolean = false): LinuxProcess {
        check(available) { "安装包未包含 ARM64 Linux 启动器" }
        val pidFile = File.createTempFile("linux-pid-", ".txt", context.cacheDir)
        val wrapped = listOf("/system/bin/sh", "-ec", "printf '%s' \"\$\$\" > \"\$1\"; shift; exec \"\$@\"", "alook-linux", pidFile.path) + command
        try {
            val process = ProcessBuilder(wrapped).directory(work).apply {
                if (quiet) redirectError(File("/dev/null")) else redirectErrorStream(true)
                environment().apply { clear(); put("PATH", "/system/bin"); put("HOME", base.path); put("TMPDIR", context.cacheDir.path) }
            }.start()
            try {
                val until = System.currentTimeMillis() + 2000
                while (pidFile.length() == 0L && process.isAlive && System.currentTimeMillis() < until) Thread.sleep(5)
                val pid = pidFile.readText().toIntOrNull() ?: error("无法确认 Linux 子进程")
                val started = processFields(pid)?.getOrNull(19)
                check(!process.isAlive || started != null) { "无法确认 Linux 子进程" }
                return LinuxProcess(process, pid, started)
            } catch (failure: Throwable) {
                process.destroyForcibly()
                throw failure
            }
        } finally {
            pidFile.delete()
        }
    }
    private suspend fun execute(command: List<String>): String = withContext(Dispatchers.IO) {
        val task = synchronized(lock) {
            check(running == null) { "已有命令正在执行" }
            start(command).also { running = it }
        }
        val process = task.process
        try {
            process.outputStream.close()
            val output = StringBuilder()
            process.inputStream.bufferedReader().use { reader ->
                val buffer = CharArray(4096)
                while (true) {
                    ensureActive()
                    val count = reader.read(buffer); if (count < 0) break
                    output.append(buffer, 0, count); if (output.length > 65536) output.delete(0, output.length - 65536)
                }
            }
            check(process.waitFor() == 0) { output.toString().takeLast(2048).ifBlank { "Linux 命令未完成" } }
            output.toString()
        } finally {
            if (process.isAlive) terminate(task)
            synchronized(lock) { if (running === task) running = null }
        }
    }
    private fun dns() {
        val cm = context.getSystemService(ConnectivityManager::class.java)
        val servers = cm.activeNetwork?.let { cm.getLinkProperties(it)?.dnsServers }.orEmpty().mapNotNull { it.hostAddress }
        val content = linuxDns(servers)
        val target = File(root, "etc/resolv.conf")
        if (content.isBlank()) { check(target.isFile) { "连接网络后再运行 Linux" }; return }
        val temp = File(root, "etc/resolv.conf.alook")
        temp.writeText(content); Files.move(temp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
    }
    suspend fun install() = operations.withLock { withContext(Dispatchers.IO) {
        check(available)
        check(!installed && !File(base, "ubuntu-previous").exists() && (!root.exists() || root.list()?.isEmpty() == true)) { "已有 Ubuntu 数据，保留原环境" }
        seed("field-log-timeline", File(work, "field-log-timeline"))
        seed("personal_workflow.md", File(work, "personal_workflow.md"))
        if (!installed) {
            val archive = File(base, "ubuntu.download")
            val stage = File(base, "ubuntu-stage").apply { if (exists()) deleteRecursively(); mkdirs() }
            try {
                val client = OkHttpClient.Builder().followRedirects(false).readTimeout(60, TimeUnit.SECONDS).build()
                val call = client.newCall(Request.Builder().url("https://cdimage.ubuntu.com/ubuntu-base/releases/24.04.4/release/$UBUNTU_IMAGE").build())
                download = call
                call.execute().use { response ->
                    check(response.isSuccessful)
                    response.body.byteStream().use { input -> verifyLinuxArchive(input, archive, UBUNTU_SHA256) { ensureActive() } }
                }
                execute(listOf("/system/bin/tar", "-xzf", archive.path, "-C", stage.path, "--exclude=usr/bin/perl5.38.2", "--exclude=usr/bin/uncompress"))
                for ((alias, original) in listOf("perl5.38.2" to "perl", "uncompress" to "gunzip")) File(stage, "usr/bin/$original").copyTo(File(stage, "usr/bin/$alias"), overwrite = true)
                check(File(stage, "usr/bin/env").isFile)
                File(stage, "work").mkdirs()
                val previous = File(base, "ubuntu-previous")
                check(!previous.exists()) { "先检查保留的旧环境 ubuntu-previous" }
                if (root.exists()) check(root.renameTo(previous))
                if (!stage.renameTo(root)) { if(previous.exists()) previous.renameTo(root); error("无法启用 Ubuntu，原环境保留") }
                if(previous.exists()) previous.deleteRecursively()
            } finally { download = null; archive.delete(); stage.deleteRecursively() }
        }
        installPackages("python3 git")
    } }
    suspend fun packages(text: String): String = operations.withLock { installPackages(text) }
    suspend fun installDesktop(): String = packages("tigervnc-standalone-server tigervnc-tools xauth xterm xfonts-base")
    private suspend fun installPackages(text: String): String {
        val packages = packageNames(text)
        check(installed); dns()
        execute(listOf(launcher.path) + linuxArgs(root, work, listOf("apt-get", "-o", "APT::Update::Error-Mode=any", "update")))
        return execute(listOf(launcher.path) + linuxArgs(root, work, listOf("env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "-y", "--no-install-recommends", "install") + packages))
    }
    suspend fun run(text: String): String = operations.withLock { check(installed); dns(); execute(listOf(launcher.path) + linuxArgs(root, work, listOf("sh", "-ec", text))) }

    private val agentDir = File(root, "opt/alook")
    val prepared get() = File(agentDir, "node/bin/node").isFile && File(agentDir, "daemon-${BuildConfig.VERSION_NAME}/dist/cli/index.js").isFile
    val hasCodex get() = File(agentDir, "node/bin/codex").exists() || File(root,"usr/local/bin/codex").exists()

    suspend fun prepareDaemon() = operations.withLock { withContext(Dispatchers.IO) {
        check(installed) { "请先安装 Ubuntu" }
        agentDir.mkdirs()
        dns()
        val archive = File.createTempFile("install-", ".tgz", agentDir)
        val guest = "/opt/alook/${archive.name}"
        suspend fun unpack(destination: String, strip: Int) {
            val script = """
                cd /opt/alook
                stage=${'$'}(mktemp -d)
                trap 'rmdir "${'$'}stage" 2>/dev/null || true' EXIT
                tar xzf "${'$'}1" --strip-components="${'$'}2" -C "${'$'}stage"
                test ! -e "${'$'}3"
                mv "${'$'}stage" "${'$'}3"
            """.trimIndent()
            execute(listOf(launcher.path) + linuxArgs(root,work,listOf("sh","-ec",script,"install",guest,strip.toString(),destination)))
        }
        try {
            if (!File(agentDir, "node/bin/node").isFile) {
                val url = "https://nodejs.org/dist/v22.22.0/node-v22.22.0-linux-arm64.tar.gz"
                val call = OkHttpClient().newCall(Request.Builder().url(url).build())
                download = call
                call.execute().use {
                    check(it.isSuccessful) { "Node 下载失败 · HTTP ${it.code}" }
                    verifyLinuxArchive(it.body.byteStream(), archive, "25ba95dfb96871fa2ef977f11f95ea90818c8fa15c0f2110771db08d4ba423be") { ensureActive() }
                }
                unpack("node",1)
            }
            if (!prepared) {
                context.assets.open("alook-daemon.tgz").use { input -> archive.outputStream().use { input.copyTo(it) } }
                unpack("daemon-${BuildConfig.VERSION_NAME}",0)
            }
            execute(listOf(launcher.path) + linuxArgs(root,work,listOf("sh","-ec",
                "cd /opt/alook && ln -sfn daemon-${BuildConfig.VERSION_NAME} current && chmod +x current/dist/cli/index.js && ln -sfn /opt/alook/current/dist/cli/index.js node/bin/alook && node -v && alook daemon list")))
        } finally { download = null; archive.delete() }
    } }

    fun launchAgent(profile: File, args: List<String>): Process {
        check(prepared) { "请先准备 Linux 运行环境" }
        dns()
        profile.mkdirs()
        File(agentDir, "profile").mkdirs()
        val command = linuxArgs(root,work,listOf("env","CODEX_HOME=/opt/alook/profile",
            "SSL_CERT_FILE=/opt/alook/ca.pem","CURL_CA_BUNDLE=/opt/alook/ca.pem","GIT_SSL_CAINFO=/opt/alook/ca.pem",
            "ALOOK_DATA_DIR=/root/.alook","ALOOK_LOCAL_BRIDGE_PATH=/root/.alook/s","ALOOK_CODEX_INHERIT_INSTRUCTIONS=1") + args, profile)
        val task = start(listOf(launcher.path) + command)
        synchronized(lock) { running = task }
        return task.process
    }

    fun writeCertificates() {
        val store = java.security.KeyStore.getInstance("AndroidCAStore").apply { load(null) }
        val encoder = Base64.getMimeEncoder(64, byteArrayOf(10))
        File(agentDir, "ca.pem").bufferedWriter().use { out ->
            for (alias in store.aliases()) {
                out.appendLine("-----BEGIN CERTIFICATE-----")
                out.appendLine(encoder.encodeToString(store.getCertificate(alias).encoded))
                out.appendLine("-----END CERTIFICATE-----")
            }
        }
    }

    suspend fun openWindow(show: suspend (VncConnection) -> Unit) = operations.withLock {
        withContext(Dispatchers.IO) {
            check(installed && desktopInstalled) { "请先安装图形窗口软件包" }
            val directory = Files.createTempDirectory(File(root, "tmp").toPath(), "alook-vnc-").toFile()
            try {
                val password = Base64.getEncoder().encodeToString(ByteArray(6).also(SecureRandom()::nextBytes))
                val task = start(listOf(launcher.path) + linuxArgs(root, work, linuxWindowArgs("/tmp/${directory.name}")), quiet = true)
                useLinuxWindow(task.process, password, terminate = {
                    terminate(task)
                    check(task.process.waitFor(3, TimeUnit.SECONDS)) { "Linux 窗口进程未退出" }
                }) {
                    VncConnection(LINUX_VNC_PORT, password).use { show(it) }
                }
            } finally {
                if (!Files.isSymbolicLink(directory.toPath())) {
                    for (name in listOf("password", "display", "xauthority", "xauthority-n")) File(directory, name).delete()
                }
                directory.delete()
            }
        }
    }

    fun cancel() {
        download?.cancel()
        synchronized(lock) { running }?.let(::terminate)
    }
    private fun terminate(task: LinuxProcess) {
        val captured = linkedMapOf<Int, String>()
        fun identity(pid: Int) = processFields(pid)?.getOrNull(19)
        fun freeze(pid: Int, expectedStart: String? = null, parent: Int? = null) {
            val fields = processFields(pid) ?: return
            val start = fields.getOrNull(19) ?: return
            if (expectedStart != null && start != expectedStart) return
            if (parent != null && fields.getOrNull(1)?.toIntOrNull() != parent) return
            if (captured.putIfAbsent(pid, start) != null) return
            runCatching { AndroidProcess.sendSignal(pid, 19) }
            val children = runCatching { File("/proc/$pid/task/$pid/children").readText().trim().split(' ').mapNotNull { it.toIntOrNull() } }.getOrDefault(emptyList())
            children.forEach { freeze(it, parent = pid) }
        }
        task.start?.let { freeze(task.pid, expectedStart = it) }
        captured.entries.reversed().forEach { (pid, start) -> if(identity(pid) == start) runCatching { AndroidProcess.sendSignal(pid, 9) } }
        task.process.destroyForcibly()
    }
    override fun close() = cancel()
}
