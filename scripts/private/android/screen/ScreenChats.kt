package ai.alook.android

import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.Flow
import java.io.File
import org.json.JSONObject
import org.json.JSONArray

internal object ScreenBotPreference {
    private fun prefs(context: Context) = context.getSharedPreferences("screen_bot", Context.MODE_PRIVATE)
    fun id(context: Context) = prefs(context).getString("id", null)
    fun save(context: Context, bot: JSONObject) {
        prefs(context).edit().putString("id", bot.getString("id")).putString("name", bot.getString("name")).apply()
        val shortcut = ShortcutInfo.Builder(context, "default-bot")
            .setShortLabel(bot.getString("name").take(30)).setLongLived(true)
            .setIcon(Icon.createWithResource(context, android.R.drawable.ic_dialog_email))
            .setCategories(setOf("ai.alook.android.SHARE_BOT"))
            .setIntent(Intent(context, PersonalShare::class.java).setAction(Intent.ACTION_SEND)
                .putExtra("bot", bot.getString("id"))).build()
        context.getSystemService(ShortcutManager::class.java).pushDynamicShortcut(shortcut)
    }
}

internal object ScreenChats : ScreenChatHost {
    private lateinit var app: Context
    override val screenChatVisible = MutableStateFlow(false)
    @Volatile var draftOpen = false
    val status = MutableStateFlow<ScreenTaskStatus?>(null)
    fun forContext(context: Context): ScreenChats { app = context.applicationContext; return this }
    override fun screenTaskStatuses(): Flow<ScreenTaskStatus?> = status
    override fun openScreenChat(capture: ScreenCapture?, voice: Boolean) {
        val image = capture?.jpeg?.let { bytes ->
            runCatching { File.createTempFile("screen-", ".jpg", app.cacheDir).also { it.writeBytes(bytes) } }.getOrNull()
        }
        val problem = captureProblem(if (image == null) capture?.copy(jpeg = null) else capture, Build.VERSION.SDK_INT)
        val intent = Intent(app, ScreenChatActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra("text", capture?.text.orEmpty()).putExtra("source", capture?.source.orEmpty()).putExtra("voice", voice)
            .putExtra("capture", image?.name).putExtra("problem", problem?.name)
        app.startActivity(intent)
    }
    override fun openScreenConversation(teamId: String, sessionId: String) {
        app.startActivity(Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra("alook-private-dm", sessionId.removePrefix("channels/")))
    }
    fun ownBots(api: PersonalApi): List<JSONObject> {
        val owner = api.request("account").getJSONObject("user").getString("id")
        val list = api.request("bots").getJSONArray("bots")
        return (0 until list.length()).map { list.getJSONObject(it) }.filter { it.optString("ownerUserId") == owner }
    }
    fun send(api: PersonalApi, bot: String, text: String, image: ByteArray? = null): JSONObject {
        check(ownBots(api).any { it.getString("id") == bot }) { "助手已不可用，请重新选择" }
        val dm = api.request("channels", JSONObject().put("type", "dm").put("userId", bot))
        val route = "channels/" + Uri.encode(dm.getJSONObject("conversation").getString("id"))
        val attachments = JSONArray()
        val content = if (text.length <= 4000) text else text.take(3500) + "\n完整内容见附件 context.txt。"
        val message = JSONObject().put("content", content)
        if (text.length > 4000) {
            val uploaded = api.request("$route/attachments", multipart = "Content-Disposition: form-data; name=\"file\"; filename=\"context.txt\"\r\nContent-Type: text/plain", file = text.toByteArray())
            attachments.put(uploaded.getString("id"))
        }
        if (image != null) {
            require(image.size <= 16 * 1024 * 1024)
            val upload = api.request("$route/attachments", multipart = "Content-Disposition: form-data; name=\"file\"; filename=\"screen.jpg\"\r\nContent-Type: image/jpeg", file = image)
            attachments.put(upload.getString("id"))
        }
        if (attachments.length() > 0) message.put("attachments", attachments)
        return api.request("$route/messages", message).getJSONObject("message")
    }
}
