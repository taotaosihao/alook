package ai.alook.android

import android.content.Context
import android.net.ConnectivityManager
import android.os.Process as AndroidProcess
import kotlinx.coroutines.*
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.InputStream
import java.net.URI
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
internal const val NODE_VERSION = "v24.24.0"
internal const val NODE_SHA256 = "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8"
internal const val DSH_OFFICIAL_BASE_URL = "https://api.deepseek.com/anthropic"
internal const val DSH_CUSTOM_KEY_ENV = "ALOOK_CUSTOM_API_KEY"
internal val DSH_CUSTOM_APIS = listOf(
    "openai-completions",
    "openai-responses",
    "anthropic-messages",
    "google-generative-ai",
)
private const val DSH_PATCH_BEGIN = "# BEGIN ALOOK-MANAGED-DSH-PROVIDER"
private const val DSH_PATCH_END = "# END ALOOK-MANAGED-DSH-PROVIDER"

internal data class DshCustomProvider(
    val api: String,
    val baseUrl: String,
    val models: List<String>,
)

private fun isLocalOrPrivateHost(host: String): Boolean {
    if (host == "localhost" || host == "127.0.0.1") return true
    val parts = host.split('.').mapNotNull { it.toIntOrNull() }
    if (parts.size != 4 || parts.any { it !in 0..255 }) return false
    val (a, b) = parts
    return a == 10 || (a == 192 && b == 168) || (a == 172 && b in 16..31) || (a == 100 && b in 64..127)
}

internal fun normalizeDshBaseUrl(input: String): String {
    val raw = input.trim()
    if (raw.isEmpty()) return ""
    val uri = URI(raw)
    val host = uri.host?.lowercase() ?: throw IllegalArgumentException("missing host")
    require(host.matches(Regex("[a-z0-9.-]+")))
    val scheme = uri.scheme?.lowercase() ?: throw IllegalArgumentException("missing scheme")
    require(scheme == "https" || (scheme == "http" && isLocalOrPrivateHost(host)))
    require(uri.userInfo == null && uri.rawQuery == null && uri.rawFragment == null)
    require(uri.port == -1 || uri.port in 1..65535)
    val defaultPort = if (scheme == "https") 443 else 80
    val path = uri.normalize().rawPath.trimEnd('/')
    return "$scheme://$host" + (if (uri.port in listOf(-1, defaultPort)) "" else ":${uri.port}") + path
}

internal fun parseDshModelIds(input: String): List<String> {
    val models = input.split(Regex("[\\s,，;]+")).map { it.trim() }.filter { it.isNotEmpty() }.distinct()
    require(models.isNotEmpty() && models.all { it.matches(Regex("[A-Za-z0-9._:/@+-]{1,128}")) })
    return models
}

private fun validateEnvSecret(value: String): String {
    val key = value.trim()
    require(key.isNotEmpty() && key.none { it.isWhitespace() || it.isISOControl() || it == '#' || it == '"' || it == '\'' })
    return key
}

internal fun parseEnvMap(text: String): Map<String, String> {
    val map = linkedMapOf<String, String>()
    for (line in text.lineSequence()) {
        val trimmed = line.trim()
        if (trimmed.isEmpty() || trimmed.startsWith("#")) continue
        val idx = trimmed.indexOf('=')
        if (idx <= 0) continue
        val name = trimmed.substring(0, idx).trim()
        val value = trimmed.substring(idx + 1).trim().removeSurrounding("\"").removeSurrounding("'")
        if (name.isNotEmpty() && value.isNotEmpty()) map[name] = value
    }
    return map
}

internal fun upsertEnvValues(existing: String, updates: Map<String, String?>): String {
    val managed = updates.keys
    val kept = existing.lineSequence().filter { line ->
        val trimmed = line.trim()
        if (trimmed.isEmpty() || trimmed.startsWith("#")) return@filter true
        val idx = trimmed.indexOf('=')
        if (idx <= 0) return@filter true
        trimmed.substring(0, idx).trim() !in managed
    }.toList().dropLastWhile { it.isBlank() }
    val appended = updates.entries.mapNotNull { (k, v) -> v?.let { "$k=$it" } }
    val all = kept + appended
    return if (all.isEmpty()) "" else all.joinToString("\n") + "\n"
}

internal fun parseDshEnv(text: String): Pair<String?, String?> {
    val map = parseEnvMap(text)
    return map["DEEPSEEK_API_KEY"] to map["DEEPSEEK_BASE_URL"]
}

internal fun mergeDshEnv(existing: String, apiKey: String, baseUrl: String = ""): String {
    val key = validateEnvSecret(apiKey)
    val url = normalizeDshBaseUrl(baseUrl)
    return upsertEnvValues(existing, linkedMapOf("DEEPSEEK_API_KEY" to key, "DEEPSEEK_BASE_URL" to url.ifEmpty { null }))
}

internal fun removeDshEnvKeys(existing: String): String =
    upsertEnvValues(existing, mapOf("DEEPSEEK_API_KEY" to null, "DEEPSEEK_BASE_URL" to null))

private fun stripDshCustomProviderPatch(existing: String): String {
    val kept = mutableListOf<String>()
    var skipping = false
    for (line in existing.lineSequence()) {
        val trimmed = line.trim()
        if (trimmed == DSH_PATCH_BEGIN) {
            skipping = true
            continue
        }
        if (skipping) {
            if (trimmed == DSH_PATCH_END) skipping = false
            continue
        }
        kept.add(line)
    }
    val nonTrivial = kept.map { it.trim() }.filter { it.isNotEmpty() && !it.startsWith("#") }
    if (nonTrivial.isEmpty() || nonTrivial == listOf("[]")) return ""
    return kept.dropLastWhile { it.isBlank() }.joinToString("\n")
}

internal fun upsertDshCustomProviderPatch(existing: String, provider: DshCustomProvider): String {
    require(provider.api in DSH_CUSTOM_APIS)
    val url = normalizeDshBaseUrl(provider.baseUrl)
    require(url.isNotEmpty())
    val models = parseDshModelIds(provider.models.joinToString(","))
    val block = buildString {
        appendLine(DSH_PATCH_BEGIN)
        appendLine("- insert:")
        appendLine("    - id: alook-custom-provider")
        appendLine("      name: '@deepseek-ai/dsh-llm-pi-ai/provider'")
        appendLine("      config:")
        appendLine("        provider: custom")
        appendLine("        displayName: Custom Provider")
        appendLine("        apiKeyEnv: $DSH_CUSTOM_KEY_ENV")
        appendLine("        api: ${provider.api}")
        appendLine("        baseURL: \"$url\"")
        appendLine("        models:")
        for (model in models) {
            appendLine("          - id: \"$model\"")
            appendLine("            name: \"$model\"")
        }
        appendLine("- id: agent-default-model")
        appendLine("  config:")
        appendLine("    provider: custom")
        appendLine("    model: \"${models.first()}\"")
        append(DSH_PATCH_END)
    }
    val prefix = stripDshCustomProviderPatch(existing)
    return if (prefix.isEmpty()) "$block\n" else "$prefix\n$block\n"
}

internal fun removeDshCustomProviderPatch(existing: String): String {
    val prefix = stripDshCustomProviderPatch(existing)
    return if (prefix.isEmpty()) "[]\n" else "$prefix\n"
}

internal fun parseDshCustomProvider(yaml: String): DshCustomProvider? {
    val lines = mutableListOf<String>()
    var active = false
    for (line in yaml.lineSequence()) {
        val trimmed = line.trim()
        if (trimmed == DSH_PATCH_BEGIN) {
            active = true
            continue
        }
        if (trimmed == DSH_PATCH_END) break
        if (active) lines.add(trimmed)
    }
    if (!active) return null
    var api: String? = null
    var baseUrl: String? = null
    val models = mutableListOf<String>()
    for (line in lines) {
        when {
            line.startsWith("api:") -> api = line.removePrefix("api:").trim().removeSurrounding("\"").removeSurrounding("'")
            line.startsWith("baseURL:") -> baseUrl = line.removePrefix("baseURL:").trim().removeSurrounding("\"").removeSurrounding("'")
            line.startsWith("- id:") -> {
                val id = line.removePrefix("- id:").trim().removeSurrounding("\"").removeSurrounding("'")
                if (id != "alook-custom-provider" && id != "agent-default-model" && id.isNotEmpty()) models.add(id)
            }
        }
    }
    if (api == null || baseUrl == null || models.isEmpty()) return null
    return DshCustomProvider(api, baseUrl, models)
}

internal fun nodeActivationScript(nodeVersion: String, daemonVersion: String): String = """
    cd /opt/alook
    target="node-$nodeVersion"
    prev=""
    if [ -L node ]; then
      link=${'$'}(readlink node)
      if [ "${'$'}link" != "${'$'}target" ] && [ -d "${'$'}link" ]; then prev="${'$'}link"; fi
    elif [ -d node ]; then
      prev="node-legacy-${'$'}${'$'}"
      mv node "${'$'}prev"
    fi
    ln -sfn "${'$'}target" node
    if [ -n "${'$'}prev" ] && [ -d "${'$'}prev/lib/node_modules" ]; then
      for pkg in "${'$'}prev"/lib/node_modules/*; do
        [ -e "${'$'}pkg" ] || continue
        base=${'$'}(basename "${'$'}pkg")
        case "${'$'}base" in npm|corepack) continue ;; esac
        if [ ! -e "${'$'}target/lib/node_modules/${'$'}base" ]; then
          mv "${'$'}pkg" "${'$'}target/lib/node_modules/${'$'}base"
        fi
      done
    fi
    if [ -n "${'$'}prev" ] && [ -d "${'$'}prev/bin" ]; then
      for bin in "${'$'}prev"/bin/*; do
        [ -e "${'$'}bin" ] || [ -L "${'$'}bin" ] || continue
        base=${'$'}(basename "${'$'}bin")
        case "${'$'}base" in node|npm|npx|corepack|alook) continue ;; esac
        if [ ! -e "${'$'}target/bin/${'$'}base" ] && [ ! -L "${'$'}target/bin/${'$'}base" ]; then
          mv "${'$'}bin" "${'$'}target/bin/${'$'}base"
        fi
      done
    fi
    if [ -n "${'$'}prev" ] && [ "${'$'}prev" != "${'$'}target" ]; then
      rm -rf "${'$'}prev"
    fi
    ln -sfn "daemon-$daemonVersion" current
    chmod +x current/dist/cli/index.js
    ln -sfn /opt/alook/current/dist/cli/index.js node/bin/alook
""".trimIndent()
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
    private val nodeDir get() = File(agentDir, "node-$NODE_VERSION")
    private val daemonEntry get() = File(agentDir, "daemon-${BuildConfig.VERSION_NAME}/dist/cli/index.js")
    private val nodeReady get() = File(nodeDir, "bin/node").isFile &&
        runCatching { File(agentDir, "node").canonicalFile == nodeDir.canonicalFile }.getOrDefault(false)
    val prepared get() = nodeReady && daemonEntry.isFile
    val hasCodex get() = File(agentDir, "node/bin/codex").exists() || File(root,"usr/local/bin/codex").exists()
    val hasDsh get() = File(agentDir, "node/bin/dsh").exists() || File(root,"usr/local/bin/dsh").exists()
    private val dshEnvFile get() = File(root, "root/.dsh/.env")
    private val dshPatchFile get() = File(root, "root/.dsh/cordis.patch.yml")
    val hasDshKey get() = runCatching { parseDshEnv(dshEnvFile.readText()).first != null }.getOrDefault(false)
    val dshBaseUrl get() = runCatching { parseDshEnv(dshEnvFile.readText()).second }.getOrNull()
    val hasDshCustomKey get() = runCatching { parseEnvMap(dshEnvFile.readText())[DSH_CUSTOM_KEY_ENV] != null }.getOrDefault(false)
    val dshCustomProvider get() = runCatching { parseDshCustomProvider(dshPatchFile.readText()) }.getOrNull()

    private fun writePrivateFile(target: File, content: String) {
        val dir = target.parentFile!!
        dir.mkdirs()
        dir.setReadable(false, false); dir.setReadable(true, true)
        dir.setWritable(false, false); dir.setWritable(true, true)
        dir.setExecutable(false, false); dir.setExecutable(true, true)
        val temp = File.createTempFile("dsh-", ".tmp", dir)
        try {
            temp.setReadable(false, false); temp.setReadable(true, true)
            temp.setWritable(false, false); temp.setWritable(true, true)
            temp.writeText(content)
            Files.move(temp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
        } finally {
            if (temp.exists()) temp.delete()
        }
    }

    fun saveDshEnv(apiKey: String?, baseUrl: String = "", deactivateCustom: Boolean = false) {
        check(installed) { "请先安装 Ubuntu" }
        val existing = runCatching { dshEnvFile.readText() }.getOrDefault("")
        val updates = linkedMapOf<String, String?>()
        val trimmedKey = apiKey?.trim().orEmpty()
        if (trimmedKey.isNotEmpty()) {
            updates["DEEPSEEK_API_KEY"] = validateEnvSecret(trimmedKey)
        } else {
            require(parseDshEnv(existing).first != null) { "请填写 API Key" }
        }
        val normalizedUrl = normalizeDshBaseUrl(baseUrl)
        updates["DEEPSEEK_BASE_URL"] = normalizedUrl.ifEmpty { null }
        writePrivateFile(dshEnvFile, upsertEnvValues(existing, updates))
        if (deactivateCustom && dshPatchFile.isFile) {
            val patch = removeDshCustomProviderPatch(runCatching { dshPatchFile.readText() }.getOrDefault(""))
            writePrivateFile(dshPatchFile, patch)
        }
    }

    fun saveDshCustomProvider(api: String, baseUrl: String, modelsText: String, apiKey: String?) {
        check(installed) { "请先安装 Ubuntu" }
        val existingEnv = runCatching { dshEnvFile.readText() }.getOrDefault("")
        val trimmedKey = apiKey?.trim().orEmpty()
        if (trimmedKey.isNotEmpty()) {
            val validKey = validateEnvSecret(trimmedKey)
            writePrivateFile(dshEnvFile, upsertEnvValues(existingEnv, mapOf(DSH_CUSTOM_KEY_ENV to validKey)))
        } else {
            require(parseEnvMap(existingEnv)[DSH_CUSTOM_KEY_ENV] != null) { "请填写 API Key" }
        }
        val provider = DshCustomProvider(api, normalizeDshBaseUrl(baseUrl), parseDshModelIds(modelsText))
        val existingPatch = runCatching { dshPatchFile.readText() }.getOrDefault("")
        writePrivateFile(dshPatchFile, upsertDshCustomProviderPatch(existingPatch, provider))
    }

    fun deactivateDshCustomProvider() {
        if (!dshPatchFile.isFile) return
        val patch = removeDshCustomProviderPatch(runCatching { dshPatchFile.readText() }.getOrDefault(""))
        writePrivateFile(dshPatchFile, patch)
    }

    fun clearDshCustomProvider() {
        deactivateDshCustomProvider()
        if (!dshEnvFile.isFile) return
        val content = upsertEnvValues(runCatching { dshEnvFile.readText() }.getOrDefault(""), mapOf(DSH_CUSTOM_KEY_ENV to null))
        if (content.isEmpty()) dshEnvFile.delete() else writePrivateFile(dshEnvFile, content)
    }

    fun clearDshEnv() {
        if (!dshEnvFile.isFile) return
        val content = removeDshEnvKeys(runCatching { dshEnvFile.readText() }.getOrDefault(""))
        if (content.isEmpty()) dshEnvFile.delete() else writePrivateFile(dshEnvFile, content)
    }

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
            if (!File(nodeDir, "bin/node").isFile) {
                val url = "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-linux-arm64.tar.gz"
                val call = OkHttpClient().newCall(Request.Builder().url(url).build())
                download = call
                call.execute().use {
                    check(it.isSuccessful) { "Node 下载失败 · HTTP ${it.code}" }
                    verifyLinuxArchive(it.body.byteStream(), archive, NODE_SHA256) { ensureActive() }
                }
                unpack("node-$NODE_VERSION",1)
            }
            if (!daemonEntry.isFile) {
                context.assets.open("alook-daemon.tgz").use { input -> archive.outputStream().use { input.copyTo(it) } }
                unpack("daemon-${BuildConfig.VERSION_NAME}",0)
            }
            execute(listOf(launcher.path) + linuxArgs(root,work,listOf("sh","-ec",
                nodeActivationScript(NODE_VERSION, BuildConfig.VERSION_NAME) + "\nnode -v && alook daemon list")))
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
