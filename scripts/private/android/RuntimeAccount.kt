package ai.alook.android

import android.content.Context
import android.util.AtomicFile
import java.io.File
import java.net.URI
import java.security.MessageDigest
import org.json.JSONObject

internal const val officialEndpoint = "https://api.openai.com/v1"

internal fun normalizeEndpoint(input: String): String {
    val uri = URI(input.trim().ifBlank { officialEndpoint })
    require(uri.scheme.equals("https", true) && uri.host?.matches(Regex("[A-Za-z0-9.-]+")) == true)
    require(uri.userInfo == null && uri.rawQuery == null && uri.rawFragment == null)
    require(uri.port == -1 || uri.port in 1..65535)
    val path = uri.normalize().rawPath.trimEnd('/')
    require(!path.endsWith("/responses", true) && !path.endsWith("/chat/completions", true))
    return "https://" + uri.host.lowercase() + (if (uri.port in listOf(-1,443)) "" else ":${uri.port}") + path
}

internal fun profileDir(base: File, endpoint: String?): File {
    if (endpoint == null) return File(base, "codex")
    val digest = MessageDigest.getInstance("SHA-256").digest(endpoint.toByteArray())
    return File(base, "api-" + digest.take(12).joinToString("") { "%02x".format(it) })
}

internal class RuntimeAccount(context: Context) {
    private val prefs = context.getSharedPreferences("codex_connection", 0)
    val root = File(context.noBackupFilesDir, "rt")
    val endpoint get() = prefs.getString("endpoint", null)
    val home get() = profileDir(root, endpoint)

    fun hasLogin(address: String? = endpoint): Boolean = runCatching {
        val auth = JSONObject(File(profileDir(root, address), "auth.json").readText())
        if (address == null) !auth.optJSONObject("tokens")?.optString("access_token").isNullOrBlank()
        else auth.optString("OPENAI_API_KEY").isNotBlank()
    }.getOrDefault(false)

    fun selectDevice() = check(prefs.edit().remove("endpoint").commit())

    fun save(address: String, key: String) {
        val url = normalizeEndpoint(address)
        require(key.isNotBlank() && key.none { it.isWhitespace() || it.isISOControl() })
        val dir = profileDir(root, url).apply { mkdirs() }
        val file = AtomicFile(File(dir, "auth.json"))
        val out = file.startWrite()
        try {
            out.write(JSONObject().put("auth_mode","apikey").put("OPENAI_API_KEY",key).toString().toByteArray())
            file.finishWrite(out)
        } catch (error: Exception) {
            file.failWrite(out)
            throw error
        }
        check(prefs.edit().putString("endpoint",url).commit())
    }
}
