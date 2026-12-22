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
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal const val UBUNTU_IMAGE = "ubuntu-base-24.04.4-base-arm64.tar.gz"
internal const val UBUNTU_SHA256 = "04207713ece899c3740823d33690441ad3a7f0ded1101aca744e2b0f37ac7ff2"
internal fun linuxArgs(root: File, work: File, args: List<String>): List<String> = listOf("-r", root.path, "-b", "/dev:/dev", "-b", "/proc:/proc", "-b", "/sys:/sys", "-b", "${work.path}:/work", "--", "/usr/bin/env", "-i", "HOME=/root", "LANG=C.UTF-8", "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "TMPDIR=/tmp", "/bin/sh", "-ec", "cd /work; exec \"\$@\"", "linux") + args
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
        check(digest.digest().joinToString("") { "%02x".format(it) } == expected) { "Ubuntu 镜像校验失败，原环境保留" }
    } catch (error: Throwable) { archive.delete(); throw error }
}

internal class PhoneLinux(private val context: Context) : AutoCloseable {
    companion object { private val operations = Mutex() }
    @Volatile private var download: okhttp3.Call? = null
    private val base = File(context.filesDir, "phone-linux").apply { mkdirs() }
    private val root = File(base, "ubuntu")
    val work = File(base, "work").apply { mkdirs() }
    private val launcher = File(context.applicationInfo.nativeLibraryDir, "libtawcroot.so")
    @Volatile private var running: Process? = null
    @Volatile private var runningPid: Int? = null
    @Volatile private var runningStart: String? = null
    private fun processFields(pid: Int) = runCatching { File("/proc/$pid/stat").readText().substringAfterLast(") ").split(' ') }.getOrNull()
    private val lock = Any()
    val available get() = launcher.canExecute()
    val installed get() = File(root, "usr/bin/env").isFile
    private fun seed(path: String, target: File) {
        val children = context.assets.list(path).orEmpty()
        if (children.isNotEmpty()) { target.mkdirs(); children.forEach { seed("$path/$it", File(target, it)) } }
        else context.assets.open(path).use { seedLinuxFile(it, target) }
    }
    private suspend fun execute(command: List<String>, directory: File = work): String = withContext(Dispatchers.IO) {
        check(available) { "安装包未包含 ARM64 Linux 启动器" }
        val process = synchronized(lock) {
            check(running == null) { "已有命令正在执行" }
            val pidFile = File.createTempFile("linux-pid-", ".txt", context.cacheDir)
            val wrapped = listOf("/system/bin/sh", "-ec", "printf '%s' \"\$\$\" > \"\$1\"; shift; exec \"\$@\"", "alook-linux", pidFile.path) + command
            ProcessBuilder(wrapped).directory(directory).redirectErrorStream(true).apply { environment().apply { clear(); put("PATH", "/system/bin"); put("HOME", base.path); put("TMPDIR", context.cacheDir.path) } }.start().also { process ->
                running = process
                val until = System.currentTimeMillis() + 2000
                while (pidFile.length() == 0L && process.isAlive && System.currentTimeMillis() < until) Thread.sleep(5)
                runningPid = pidFile.readText().toIntOrNull()
                runningStart = runningPid?.let { processFields(it)?.getOrNull(19) }
                pidFile.delete()
                if (runningPid == null || (process.isAlive && runningStart == null)) { process.destroyForcibly(); running = null; error("无法确认 Linux 子进程") }
            }
        }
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
        } finally { if (process.isAlive) cancel(); synchronized(lock) { if (running === process) { running = null; runningPid = null; runningStart = null } } }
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
    private suspend fun installPackages(text: String): String {
        val packages = packageNames(text)
        check(installed); dns()
        execute(listOf(launcher.path) + linuxArgs(root, work, listOf("apt-get", "-o", "APT::Update::Error-Mode=any", "update")))
        return execute(listOf(launcher.path) + linuxArgs(root, work, listOf("env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "-y", "--no-install-recommends", "install") + packages))
    }
    suspend fun run(text: String): String = operations.withLock { check(installed); dns(); execute(listOf(launcher.path) + linuxArgs(root, work, listOf("sh", "-ec", text))) }
    fun cancel() {
        download?.cancel()
        val snapshot = synchronized(lock) { running?.let { Triple(it, runningPid, runningStart) } } ?: return
        val process = snapshot.first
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
        snapshot.second?.let { pid -> snapshot.third?.let { start -> freeze(pid, expectedStart = start) } }
        captured.entries.reversed().forEach { (pid, start) -> if(identity(pid) == start) runCatching { AndroidProcess.sendSignal(pid, 9) } }
        process.destroyForcibly()
    }
    override fun close() = cancel()
}
