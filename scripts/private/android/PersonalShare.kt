package ai.alook.android

import android.app.Activity
import android.app.AlertDialog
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
import java.net.URL
import java.util.UUID
import javax.net.ssl.HttpsURLConnection

internal class PersonalApi {
    private val site = "https://agents.gewulogic.com"
    private val cookie get() = CookieManager.getInstance().getCookie(site + "/api/community/bots")
    fun current() = !cookie.isNullOrBlank()
    fun request(route: String, body: JSONObject? = null, multipart: String? = null, file: ByteArray? = null, pairing: String? = null): JSONObject {
        val requestCookie = cookie
        check(!requestCookie.isNullOrBlank())
        val path = if (route=="account") "/api/auth/get-session" else "/api/community/$route"
        val conn = URL(site+path).openConnection() as HttpsURLConnection
        try {
            conn.instanceFollowRedirects = false
            if (pairing == null) conn.setRequestProperty("Cookie", requestCookie)
            else {
                require(route == "daemon/activate")
                conn.setRequestProperty("Authorization", "Bearer $pairing")
            }
            conn.setRequestProperty("Origin", site)
            conn.setRequestProperty("X-Alook-Community-Contract", "26")
            conn.connectTimeout = 10000
            conn.readTimeout = 30000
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
            if ((responseCode == 401 || responseCode == 403) && requestCookie == cookie) AndroidMachine.unauthorized()
            check(responseCode in 200..299)
            return JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
        } finally { conn.disconnect() }
    }
}

class PersonalShare : Activity() {
    private val api by lazy { PersonalApi() }
    private fun launch(action: () -> Unit) {
        Thread {
            try { action() } catch (_: Exception) {
                runOnUiThread {
                    Toast.makeText(this, "分享未确认，请检查登录、网络和会话记录", Toast.LENGTH_LONG).show()
                    finish()
                }
            }
        }.start()
    }

    @Suppress("DEPRECATION")
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (intent.action != Intent.ACTION_SEND) { finish(); return }
        val originalText = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty()
        if (originalText.toByteArray().size > 16 * 1024 * 1024) {
            Toast.makeText(this, "文字超过 16 MiB，请改为分享文件", Toast.LENGTH_LONG).show(); finish(); return
        }
        val text = originalText
        val stream = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
        if (text.isBlank() && stream == null) { finish(); return }
        if (stream != null && (stream.scheme != "content" || stream.authority == "$packageName.fileprovider" ||
            checkUriPermission(stream, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION) != PackageManager.PERMISSION_GRANTED)) {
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
            if (default != null) { send(default.getString("id"), text, stream, name); return@launch }
            if (own.isEmpty()) { runOnUiThread { Toast.makeText(this, "没有可用的本人助手", Toast.LENGTH_LONG).show(); finish() }; return@launch }
            val names = own.map { it.getString("name") }.toTypedArray()
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                val dialog = AlertDialog.Builder(this).setTitle("分享给 Alook 助手")
                    .setItems(names) { _, i ->
                        val bot = own[i]
                        val confirm = AlertDialog.Builder(this).setTitle("发送给 ${names[i]}？")
                            .setMessage(listOfNotNull(name, text.take(3500)).joinToString("\n"))
                            .setPositiveButton("发送") { _, _ -> launch { ScreenBotPreference.save(this, bot); send(bot.getString("id"), text, stream, name) } }
                            .setNegativeButton("取消") { _, _ -> finish() }.setOnCancelListener { finish() }.show()
                    }.setOnCancelListener { finish() }.show()
            }
        }
    }

    private fun send(bot: String, text: String, stream: Uri?, name: String?) {
        val dm = api.request("channels", JSONObject().put("type", "dm").put("userId", bot))
        val channel = Uri.encode(dm.getJSONObject("conversation").getString("id"))
        val attachments = JSONArray()
        val message = JSONObject().put("content", if (text.length <= 4000) text else text.take(3500) + "\n完整内容见附件 context.txt。")
        if (text.length > 4000) {
            val uploaded = api.request("channels/$channel/attachments", multipart = "Content-Disposition: form-data; name=\"file\"; filename=\"context.txt\"\r\nContent-Type: text/plain", file = text.toByteArray())
            attachments.put(uploaded.getString("id"))
        }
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
            val header = "Content-Disposition: form-data; name=\"file\"; filename=\"$name\"\r\nContent-Type: $type"
            val attachment = api.request("channels/$channel/attachments", multipart=header, file=data)
            attachments.put(attachment.getString("id"))
        }
        if (attachments.length() > 0) message.put("attachments", attachments)
        api.request("channels/$channel/messages", message).getJSONObject("message")
        runOnUiThread {
            Toast.makeText(this, "已发送", Toast.LENGTH_SHORT).show()
            finish()
        }
    }
}
