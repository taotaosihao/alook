package ai.alook.android

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.os.Process
import android.provider.OpenableColumns
import android.webkit.CookieManager
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.net.URL
import java.util.UUID
import javax.net.ssl.HttpsURLConnection

internal fun personalSessionCookies(cookie: String?): List<String> =
    cookie.orEmpty().split(';').map { it.trim() }.filter {
        (it.startsWith("__Secure-better-auth.session_token=") || it.startsWith("better-auth.session_token=")) &&
            it.substringAfter('=').isNotBlank()
    }

internal class PersonalApiException(val status: Int) : IllegalStateException("HTTP $status")

internal class PersonalApi private constructor(private val boundCookie: String?) {
    constructor() : this(null)

    private val site = "https://agents.gewulogic.com"
    private val cookie get() = CookieManager.getInstance().getCookie(site + "/api/community/bots")
    private val boundSessionCookies = personalSessionCookies(boundCookie)

    fun current(): Boolean = if (boundCookie == null) !cookie.isNullOrBlank()
        else boundSessionCookies == personalSessionCookies(cookie)

    fun bindSession(): PersonalApi? {
        val snapshot = cookie ?: return null
        return if (personalSessionCookies(snapshot).isEmpty()) null else PersonalApi(snapshot)
    }

    /** Identifies this sign-in on the phone without storing its cookie. */
    fun sessionKey(): String? = personalSessionCookies(boundCookie ?: cookie).takeIf { it.isNotEmpty() }?.let {
        java.security.MessageDigest.getInstance("SHA-256").digest(it.sorted().joinToString(";").toByteArray()).toHexString()
    }

    private fun connect(path: String, requestCookie: String? = null, bearer: String? = null): HttpsURLConnection =
        (URL(site + path).openConnection() as HttpsURLConnection).apply {
            instanceFollowRedirects = false
            if (requestCookie != null) setRequestProperty("Cookie", requestCookie)
            if (bearer != null) setRequestProperty("Authorization", "Bearer $bearer")
            setRequestProperty("Origin", site)
            setRequestProperty("X-Alook-Community-Contract", "26")
            connectTimeout = 10000
            readTimeout = 30000
        }

    fun <T> requestDeviceFile(
        route: String, machineCredential: String, upload: File?, checkActive: () -> Unit, delete: Boolean = false,
        progress: (Long) -> Unit = {}, read: (InputStream) -> T,
    ): T {
        checkActive()
        require(machineCredential.startsWith("cmk_"))
        val conn = connect(deviceFileRequestPath(route, upload != null, delete), bearer = machineCredential)
        try {
            conn.useCaches = false
            conn.setRequestProperty("Accept-Encoding", "identity")
            if (delete) conn.requestMethod = "DELETE"
            if (upload != null) {
                val size = upload.length()
                conn.requestMethod = "POST"
                conn.setFixedLengthStreamingMode(size)
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/octet-stream")
                upload.inputStream().use { input ->
                    conn.outputStream.use { output ->
                        check(copyPhoneBytes(input, output, size, "device_file_mismatch", checkActive, progress) == size) {
                            "device_file_mismatch"
                        }
                    }
                }
            }
            val status = conn.responseCode
            if (status !in 200..299) throw DeviceFileHttpException(status)
            checkActive()
            return conn.inputStream.use(read)
        } finally { conn.disconnect() }
    }

    fun request(route: String, body: JSONObject? = null, multipart: String? = null, file: ByteArray? = null, pairing: String? = null, method: String? = null, idempotencyKey: String? = null, waitMs: Int? = null): JSONObject {
        val requestCookie = boundCookie ?: cookie
        check(!requestCookie.isNullOrBlank() && (boundCookie == null || current()))
        require(pairing == null || route == "daemon/activate")
        val path = if (route=="account") "/api/auth/get-session" else "/api/community/$route"
        val conn = connect(path, requestCookie.takeIf { pairing == null }, pairing)
        try {
            if (method != null) conn.requestMethod = method
            if (waitMs != null) conn.readTimeout = waitMs
            if (idempotencyKey != null) conn.setRequestProperty("Idempotency-Key", idempotencyKey)
            if (body != null || file != null) {
                conn.doOutput = true
                val boundary = UUID.randomUUID().toString()
                conn.setRequestProperty("Content-Type", if (file == null) "application/json" else "multipart/form-data; boundary=$boundary")
                conn.outputStream.use {
                    if (file == null) it.write(body.toString().toByteArray())
                    else {
                        it.write("--$boundary\r\n$multipart\r\n\r\n".toByteArray())
                        it.write(file)
                        it.write("\r\n--$boundary--\r\n".toByteArray())
                    }
                }
            }
            val responseCode = conn.responseCode
            // 403 refuses one resource. Only 401 means the sign-in itself is gone.
            if (responseCode == 401 && requestCookie == cookie) AndroidMachine.unauthorized()
            if (responseCode !in 200..299) throw PersonalApiException(responseCode)
            return JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
        } finally { conn.disconnect() }
    }
}

class PersonalShare : Activity() {
    private val api by lazy { PersonalApi() }
    @Volatile private var sending = false

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AlookLocale.wrap(newBase))
    }

    private fun launch(action: () -> Unit) {
        Thread {
            try { action() } catch (_: Exception) {
                runOnUiThread {
                    Toast.makeText(this, tr("分享未确认，请检查登录、网络和会话记录", "Share not confirmed. Check sign-in, network, and chat history"), Toast.LENGTH_LONG).show()
                    finish()
                }
            }
        }.start()
    }

    @Suppress("DEPRECATION")
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        // A recreated page cannot know whether its first send went through, so it never sends again.
        if (state?.getBoolean("sending") == true) {
            Toast.makeText(this, tr("分享可能已发送，请查看会话记录", "This may already be shared. Check the chat history"), Toast.LENGTH_LONG).show()
            finish(); return
        }
        if (intent.action != Intent.ACTION_SEND) { finish(); return }
        val originalText = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty()
        if (originalText.toByteArray().size > 16 * 1024 * 1024) {
            Toast.makeText(this, tr("文字超过 16 MiB，请改为分享文件", "Text exceeds 16 MiB; share as a file instead"), Toast.LENGTH_LONG).show(); finish(); return
        }
        val text = originalText
        val stream = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
        if (text.isBlank() && stream == null) { finish(); return }
        if (stream != null && (stream.scheme != "content" || stream.authority == "$packageName.fileprovider" ||
            checkUriPermission(stream, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION) != PackageManager.PERMISSION_GRANTED)) {
            finish(); return
        }
        if (stream == null && text.length <= SCREEN_TEXT_LIMIT && !intent.hasExtra("bot") && !intent.hasExtra(Intent.EXTRA_SHORTCUT_ID)) {
            ScreenChats.forContext(this).openNote(sharedContext(intent.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty(), text))
            finish(); return
        }
        launch {
            val name = stream?.let {
                contentResolver.query(it, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) cursor.getString(0) else null
                }?.replace(Regex("[^\\p{L}\\p{N}_. -]"), "_")?.take(120) ?: "attachment"
            }
            val preferred = intent.getStringExtra("bot") ?: ScreenBotPreference.id(this)
            val own = ScreenChats.ownBots(api)
            val default = own.firstOrNull { it.getString("id") == preferred }
            if (default != null) {
                if (intent.hasExtra("bot") || intent.hasExtra(Intent.EXTRA_SHORTCUT_ID)) send(default.getString("id"), text, stream, name)
                else runOnUiThread { confirm(default.getString("id"), default.getString("name"), text, stream, name) }
                return@launch
            }
            if (own.isEmpty()) { runOnUiThread { Toast.makeText(this, tr("没有可用的本人助手", "No personal assistants available"), Toast.LENGTH_LONG).show(); finish() }; return@launch }
            val items = own.map { obj ->
                AlookBotItem(
                    id = obj.getString("id"),
                    name = obj.getString("name"),
                    subtitle = obj.optString("description").ifBlank { tr("本人私聊助手", "Personal DM assistant") },
                    online = true,
                )
            }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                AlookUi.showBotPicker(
                    activity = this,
                    title = tr("分享给 Alook 助手", "Share to Alook Assistant"),
                    bots = items,
                    selectedId = null,
                    defaultId = ScreenBotPreference.id(this),
                    showDefaultToggle = true,
                    initialRememberDefault = true,
                    onCancel = { finish() },
                ) { picked, rememberDefault ->
                    val bot = own.firstOrNull { it.getString("id") == picked.id } ?: run { finish(); return@showBotPicker }
                    if (rememberDefault) ScreenBotPreference.save(this, bot)
                    confirm(picked.id, picked.name, text, stream, name)
                }
            }
        }
    }

    override fun onSaveInstanceState(state: Bundle) {
        super.onSaveInstanceState(state)
        state.putBoolean("sending", sending)
    }

    private fun confirm(bot: String, botName: String, text: String, stream: Uri?, name: String?) {
        if (isFinishing || isDestroyed) return
        AlertDialog.Builder(this)
            .setTitle(tr("交给 $botName", "Give to $botName"))
            .setMessage(listOfNotNull(name, text.take(3500).takeIf { it.isNotBlank() }).joinToString("\n"))
            .setPositiveButton(tr("整理成笔记", "Turn into a note")) { _, _ -> launch { send(bot, text, stream, name, note = true) } }
            .setNeutralButton(tr("直接发送", "Send")) { _, _ -> launch { send(bot, text, stream, name) } }
            .setNegativeButton(tr("取消", "Cancel")) { _, _ -> finish() }
            .setOnCancelListener { finish() }
            .show()
    }

    private fun send(bot: String, text: String, stream: Uri?, name: String?, note: Boolean = false) {
        sending = true
        val channel = ScreenChats.conversation(api, bot)
        val attachments = JSONArray()
        if (stream != null) {
            val data = contentResolver.openInputStream(stream)!!.use { input ->
                val output = java.io.ByteArrayOutputStream()
                val buf = ByteArray(32768)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    check(output.size() + n <= 16 * 1024 * 1024)
                    output.write(buf, 0, n)
                }
                output.toByteArray()
            }
            val type = contentResolver.getType(stream)?.takeIf { it.matches(Regex("[a-zA-Z0-9.+_-]+/[a-zA-Z0-9.+_-]+")) } ?: "application/octet-stream"
            attachments.put(ScreenChats.upload(api, channel, name ?: "attachment", type, data))
        }
        if (note) {
            if (text.length > SCREEN_TEXT_LIMIT) attachments.put(ScreenChats.upload(api, channel, "shared.txt", "text/plain", text.toByteArray()))
            ScreenChats.note(api, bot, channel, "", ScreenContext(CONTEXT_SHARED, title = name.orEmpty(), text = bounded(text)), attachments, UUID.randomUUID().toString())
        } else {
            val outgoing = composeMessage(text, null)
            for (file in outgoing.files) attachments.put(ScreenChats.upload(api, channel, file.name, "text/plain", file.text.toByteArray()))
            val message = JSONObject().put("content", outgoing.content)
            if (attachments.length() > 0) message.put("attachments", attachments)
            api.request("channels/${Uri.encode(channel)}/messages", message).getJSONObject("message")
        }
        runOnUiThread {
            Toast.makeText(this, if (note) tr("已交给助手整理", "The bot is organizing it") else tr("已发送", "Sent"), Toast.LENGTH_SHORT).show()
            finish()
        }
    }
}
