package ai.alook.android

import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

internal object ScreenBotPreference {
    private fun prefs(context: Context) = context.getSharedPreferences("screen_bot", Context.MODE_PRIVATE)
    fun id(context: Context) = prefs(context).getString("id", null)
    fun name(context: Context) = prefs(context).getString("name", null)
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

/** Text recognized after the quick window opened, matched to the capture it belongs to. */
internal data class LateText(val capture: Long, val text: String)

internal object ScreenChats : ScreenChatHost {
    private lateinit var app: Context
    override val screenChatVisible = MutableStateFlow(false)
    @Volatile var draftOpen = false
    val late = MutableStateFlow<LateText?>(null)
    val status = MutableStateFlow<ScreenTaskStatus?>(null)
    fun forContext(context: Context): ScreenChats { app = context.applicationContext; return this }
    override fun screenTaskStatuses(): Flow<ScreenTaskStatus?> = status

    override fun openScreenChat(capture: ScreenCapture?, voice: Boolean) = open(capture, voice, note = false)
    fun openNote(context: ScreenContext) = open(ScreenCapture(context), voice = false, note = true)

    private fun open(capture: ScreenCapture?, voice: Boolean, note: Boolean) {
        val image = capture?.jpeg?.let { bytes ->
            runCatching { File.createTempFile("screen-", ".jpg", app.cacheDir).also { it.writeBytes(bytes) } }.getOrNull()
        }
        app.startActivity(Intent(app, ScreenChatActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra("voice", voice).putExtra("note", note).putExtra("captured", capture != null)
            .putExtra("window", capture?.window ?: -1).putExtra("capture", capture?.id ?: 0L).putExtra("reading", capture?.reading == true)
            .putExtra("image", image?.name).putExtra("context", capture?.context?.toBundle()))
    }

    override fun openScreenConversation(teamId: String, sessionId: String) = openConversation(app, sessionId.removePrefix("channels/"), "")
    fun openConversation(context: Context, channel: String, draft: String) {
        context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra(PRIVATE_DM, channel).putExtra(PRIVATE_DRAFT, draft))
    }

    /** The window under the quick window is still drawn, so it can be captured on request. */
    suspend fun screenshot(window: Int): ByteArray? {
        val service = LocalControl.connected ?: return null
        if (window < 0 || Build.VERSION.SDK_INT < 34) return null
        return try {
            windowJpeg(service, window)
        } catch (e: CancellationException) {
            throw e
        } catch (_: RuntimeException) {
            null
        }
    }

    fun ownerId(api: PersonalApi): String = api.request("account").getJSONObject("user").getString("id")
    fun ownBots(api: PersonalApi): List<JSONObject> {
        val owner = ownerId(api)
        val list = api.request("bots").getJSONArray("bots")
        return (0 until list.length()).map { list.getJSONObject(it) }.filter { it.optString("ownerUserId") == owner }
    }
    fun conversation(api: PersonalApi, bot: String): String {
        check(ownBots(api).any { it.getString("id") == bot }) { "助手已不可用，请重新选择" }
        return openChannel(api, bot)
    }
    fun openChannel(api: PersonalApi, bot: String): String =
        api.request("channels", JSONObject().put("type", "dm").put("userId", bot)).getJSONObject("conversation").getString("id")
    fun messages(api: PersonalApi, channel: String): JSONObject = api.request("${route(channel)}/messages?limit=20")

    fun send(api: PersonalApi, bot: String, text: String): JSONObject = post(api, conversation(api, bot), text)
    fun post(api: PersonalApi, channel: String, text: String, context: ScreenContext? = null, attachments: JSONArray = JSONArray(), nonce: String? = null): JSONObject {
        val outgoing = composeMessage(text, context)
        for (file in outgoing.files) attachments.put(upload(api, channel, file.name, "text/plain", file.text.toByteArray()))
        val message = JSONObject().put("content", outgoing.content)
        if (nonce != null) message.put("nonce", nonce)
        if (attachments.length() > 0) message.put("attachments", attachments)
        return api.request("${route(channel)}/messages", message).getJSONObject("message")
    }

    /** Gives the content to the bot, which writes the note. The original is stored right away. */
    fun note(api: PersonalApi, bot: String, channel: String, text: String, context: ScreenContext?, attachments: JSONArray, key: String): JSONObject {
        val body = JSONObject().put("botId", bot).put("text", text.trim()).put("attachments", attachments)
        if (context != null && !context.isEmpty) body.put("source", JSONObject().put("app", context.app.ifBlank { context.kind }.take(100)).put("title", context.title.take(300)).apply {
            if (context.url.isNotBlank()) put("url", context.url)
            if (context.text.isNotBlank()) put("text", context.text)
        })
        return api.request("notes/capture", body, idempotencyKey = key).getJSONObject("note")
    }
    fun upload(api: PersonalApi, channel: String, name: String, type: String, bytes: ByteArray): String {
        require(bytes.size <= 16 * 1024 * 1024)
        return api.request("${route(channel)}/attachments", multipart = "Content-Disposition: form-data; name=\"file\"; filename=\"$name\"\r\nContent-Type: $type", file = bytes).getString("id")
    }
    private fun route(channel: String) = "channels/" + Uri.encode(channel)
}
