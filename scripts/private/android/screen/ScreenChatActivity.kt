package ai.alook.android

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.os.Bundle
import android.speech.RecognizerIntent
import android.widget.*
import java.io.File

class ScreenChatActivity : Activity() {
    private lateinit var text: EditText
    private lateinit var bot: Button
    private lateinit var status: TextView
    private var selected: String? = null
    private var image: File? = null
    private var sending = false
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        ScreenChats.forContext(this).screenChatVisible.value = true
        selected = ScreenBotPreference.id(this)
        val file = intent.getStringExtra("capture")
        image = file?.takeIf { it.startsWith("screen-") && it.endsWith(".jpg") && !it.contains('/') }?.let { File(cacheDir, it) }
        val column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; phoneInsets() }
        bot = Button(this).apply { setText("选择助手"); setOnClickListener { choose() } }
        column.addView(bot)
        status = TextView(this).apply { setText(if (image != null) "已附带窗口截图" else "发送前可编辑屏幕文字") }
        column.addView(status)
        image?.takeIf { it.isFile }?.let { file ->
            column.addView(ImageView(this).apply { adjustViewBounds = true; maxHeight = (resources.displayMetrics.heightPixels * 0.3).toInt(); setImageURI(android.net.Uri.fromFile(file)); contentDescription = "待发送的窗口截图" })
        }
        text = EditText(this).apply { minLines = 6; hint = "描述要交给助手的任务"; setText(intent.getStringExtra("text")); gravity = android.view.Gravity.TOP }
        column.addView(text, LinearLayout.LayoutParams(-1, 0, 1f))
        column.addView(Button(this).apply { setText("语音输入"); setOnClickListener { voice() } })
        column.addView(Button(this).apply { setText("发送"); setOnClickListener { send() } })
        column.addView(Button(this).apply { setText("关闭"); setOnClickListener { finish() } })
        setContentView(column)
        loadName()
        if (intent.getBooleanExtra("voice", false)) voice()
    }
    private fun loadName() {
        Thread {
            runCatching { ScreenChats.ownBots(PersonalApi()) }.onSuccess { bots ->
                val saved = bots.firstOrNull { it.getString("id") == selected }
                runOnUiThread { bot.text = saved?.getString("name") ?: "选择助手"; if (saved == null) selected = null }
            }.onFailure { runOnUiThread { status.text = "无法读取助手，请检查登录或网络" } }
        }.start()
    }
    private fun choose() {
        if (sending) return
        Thread {
            runCatching { ScreenChats.ownBots(PersonalApi()) }.onSuccess { bots -> runOnUiThread {
                if (isFinishing) return@runOnUiThread
                val remember = CheckBox(this).apply { text = "设为默认助手"; isChecked = ScreenBotPreference.id(this@ScreenChatActivity) == null }
                AlertDialog.Builder(this).setTitle("选择助手").setView(remember).setItems(bots.map { it.getString("name") }.toTypedArray()) { _, i ->
                    selected = bots[i].getString("id"); bot.text = bots[i].getString("name"); if (remember.isChecked) ScreenBotPreference.save(this, bots[i])
                }.show()
            } }.onFailure { runOnUiThread { status.text = "无法读取助手，请检查登录或网络" } }
        }.start()
    }
    private fun voice() {
        try { startActivityForResult(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM).putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN"), 10) }
        catch (_: android.content.ActivityNotFoundException) { status.text = "没有语音服务，可以继续编辑文字" }
    }
    @Deprecated("Activity result bridge")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == 10 && resultCode == RESULT_OK) data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.let { text.append("\n$it") }
    }
    private fun send() {
        if (sending) return
        val target = selected ?: return choose()
        val content = text.text.toString().trim()
        if (content.isEmpty() && image == null) { status.text = "输入任务或附带屏幕内容"; return }
        if (content.length > 32000) { status.text = "内容超过 32000 字符，请缩短后发送"; return }
        sending = true; status.text = "发送中"
        Thread {
            runCatching { ScreenChats.send(PersonalApi(), target, if (content.startsWith("[手机任务]")) content else "[Alook 快聊]\n$content", image?.readBytes()) }
                .onSuccess { runOnUiThread { image?.delete(); image = null; status.text = "已发送"; sending = false; text.setText("") } }
                .onFailure { runOnUiThread { status.text = "发送未确认，请先查看私聊再决定是否重试"; sending = false } }
        }.start()
    }
    override fun onDestroy() {
        ScreenChats.screenChatVisible.value = false
        if (isFinishing) image?.delete()
        super.onDestroy()
    }
}
