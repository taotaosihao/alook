package ai.alook.android

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.speech.RecognizerIntent
import android.text.Editable
import android.text.InputFilter
import android.text.TextUtils
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedDispatcher
import java.io.File

internal const val PHONE_TASK_PREFIX = "[手机任务]"
internal const val SCREEN_CHAT_MAX_CHARS = 32000

internal fun togglePhoneTaskPrefix(raw: String): String {
    val trimmed = raw.trimStart()
    return if (trimmed.startsWith(PHONE_TASK_PREFIX)) {
        trimmed.removePrefix(PHONE_TASK_PREFIX).trimStart()
    } else if (trimmed.isEmpty()) {
        "$PHONE_TASK_PREFIX "
    } else {
        "$PHONE_TASK_PREFIX $trimmed"
    }
}

internal fun formatScreenSource(source: String): String {
    val clean = source.trim()
    if (clean.isEmpty()) return ""
    return clean.substringAfterLast('.').ifBlank { clean }
}

internal fun formatCompactCounter(length: Int): String = "$length/32k"

class ScreenChatActivity : Activity() {
    private lateinit var palette: AlookPalette
    private lateinit var text: EditText
    private lateinit var botButton: TextView
    private lateinit var statusPill: LinearLayout
    private lateinit var counterView: TextView
    private lateinit var taskChip: TextView
    private lateinit var sendButton: TextView
    private lateinit var voiceButton: TextView
    private lateinit var noticeView: TextView
    private lateinit var imageChipRow: LinearLayout
    private lateinit var imageLabel: TextView
    private var selected: String? = null
    private var draft = ScreenDraft()
    private var problem: ScreenCaptureProblem? = null
    private var sending = false
    private var arrivedWhileSending: Intent? = null

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AlookLocale.wrap(newBase))
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        palette = alookPalette()
        ScreenChats.forContext(this).draftOpen = true
        if (state != null) {
            selected = state.getString("bot")
            draft = ScreenDraft(
                text = state.getString("text").orEmpty(),
                captured = state.getString("captured").orEmpty(),
                image = screenImageName(state.getString("image"))?.takeIf { imageFile(it).isFile },
                source = state.getString("source").orEmpty(),
            )
            problem = ScreenCaptureProblem.entries.firstOrNull { it.name == state.getString("problem") }
        } else {
            selected = ScreenBotPreference.id(this)
            receive(intent)
        }

        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
            layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            setOnClickListener { leave() }
        }

        val sheetHeight = floatingSheetHeight(resources.displayMetrics.heightPixels, dp(236))
        val sheet = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = AlookUi.rounded(palette.canvas, dpF(22f), palette.border, dp(1).coerceAtLeast(1))
            elevation = dpF(12f)
            isClickable = true
            isFocusable = true
        }

        val dragHandleWrap = FrameLayout(this).apply {
            setPadding(0, dp(8), 0, dp(4))
            addView(
                View(this@ScreenChatActivity).apply {
                    background = AlookUi.rounded(palette.border, dpF(99f))
                },
                FrameLayout.LayoutParams(dp(34), dp(4), Gravity.CENTER),
            )
        }
        sheet.addView(dragHandleWrap)

        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(14), dp(2), dp(10), dp(8))
        }
        val titleView = TextView(this).apply {
            this.text = tr("快聊", "Quick chat")
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                marginEnd = dp(8)
            }
        }
        statusPill = AlookUi.pill(this, palette, "", AlookTone.NEUTRAL)
        botButton = TextView(this).apply {
            this.text = tr("选择助手 ▾", "Select Bot ▾")
            gravity = Gravity.CENTER
            minimumHeight = dp(34)
            maxWidth = dp(156)
            setSingleLine()
            ellipsize = TextUtils.TruncateAt.END
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            background = AlookUi.ripple(palette.secondary, dpF(999f), palette.ripple, palette.border, dp(1).coerceAtLeast(1))
            setPadding(dp(10), dp(4), dp(10), dp(4))
            isClickable = true
            isFocusable = true
            setOnClickListener { choose() }
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                marginEnd = dp(4)
            }
        }
        val closeButton = TextView(this).apply {
            this.text = "✕"
            contentDescription = tr("关闭", "Close")
            gravity = Gravity.CENTER
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            setTextColor(palette.mutedForeground)
            background = AlookUi.ripple(Color.TRANSPARENT, dpF(10f), palette.ripple)
            layoutParams = LinearLayout.LayoutParams(dp(36), dp(36))
            setOnClickListener { finish() }
        }
        header.addView(titleView)
        header.addView(statusPill)
        header.addView(View(this), LinearLayout.LayoutParams(0, 1, 1f))
        header.addView(botButton)
        header.addView(closeButton)
        sheet.addView(header)
        sheet.addView(AlookUi.divider(this, palette))

        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(8), dp(12), dp(6))
        }

        noticeView = AlookUi.bodyText(this, palette, "").apply {
            setTextColor(palette.warning)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            }
        }
        body.addView(noticeView)

        imageChipRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = AlookUi.rounded(palette.secondary, dpF(10f), palette.border, dp(1).coerceAtLeast(1))
            setPadding(dp(10), dp(6), dp(10), dp(6))
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(8)
            }
        }
        imageChipRow.addView(TextView(this).apply {
            this.text = tr("截图", "Image")
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.foreground)
            background = AlookUi.rounded(palette.card, dpF(6f))
            setPadding(dp(6), dp(2), dp(6), dp(2))
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                marginEnd = dp(8)
            }
        })
        imageLabel = TextView(this).apply {
            setSingleLine()
            ellipsize = TextUtils.TruncateAt.END
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTextColor(palette.mutedForeground)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        imageChipRow.addView(imageLabel)
        imageChipRow.addView(TextView(this).apply {
            this.text = tr("移除", "Remove")
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = AlookUi.mediumTypeface
            setTextColor(palette.danger)
            setPadding(dp(8), dp(2), dp(2), dp(2))
            setOnClickListener {
                if (sending) return@setOnClickListener
                draft.image?.let { imageFile(it).delete() }
                draft = draft.copy(image = null)
                showCapture()
            }
        })
        body.addView(imageChipRow)

        text = AlookUi.inputField(this, palette, tr("描述要交给助手的任务或问题…", "Ask your bot or describe a phone task…"), minLines = 3).apply {
            background = AlookUi.rounded(palette.card, dpF(10f), palette.border, dp(1).coerceAtLeast(1))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setPadding(dp(10), dp(8), dp(10), dp(8))
            filters = arrayOf(InputFilter.LengthFilter(SCREEN_CHAT_MAX_CHARS * 2))
            setText(draft.text)
            setSelection(length())
        }
        body.addView(text, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        sheet.addView(body, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        val toolbar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(4), dp(12), dp(10))
        }
        taskChip = AlookUi.chip(this, palette, tr(PHONE_TASK_PREFIX, "[Phone Task]"), active = false) {
            if (sending) return@chip
            val updated = togglePhoneTaskPrefix(text.text.toString())
            text.setText(updated)
            text.setSelection(updated.length)
        }.apply {
            minimumHeight = dp(34)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setPadding(dp(10), dp(4), dp(10), dp(4))
        }
        counterView = TextView(this).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            typeface = AlookUi.monoTypeface
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginStart = dp(8)
            }
        }
        voiceButton = AlookUi.button(this, palette, tr("语音", "Voice"), style = "secondary") { voice() }.apply {
            minimumHeight = dp(36)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setPadding(dp(12), dp(6), dp(12), dp(6))
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                marginEnd = dp(8)
            }
        }
        sendButton = AlookUi.button(this, palette, getString(R.string.pc_ball_send), style = "primary") { send() }.apply {
            minimumHeight = dp(36)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setPadding(dp(16), dp(6), dp(16), dp(6))
        }
        toolbar.addView(taskChip)
        toolbar.addView(counterView)
        toolbar.addView(voiceButton)
        toolbar.addView(sendButton)
        sheet.addView(toolbar)

        val sheetLp = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, sheetHeight, Gravity.BOTTOM).apply {
            leftMargin = dp(8)
            rightMargin = dp(8)
            bottomMargin = dp(8)
        }
        root.addView(sheet, sheetLp)

        text.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) = refreshEditorMeta()
        })
        refreshEditorMeta()
        showCapture()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            root.setOnApplyWindowInsetsListener { _, insets ->
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                val ime = insets.getInsets(WindowInsets.Type.ime())
                val lp = sheet.layoutParams as FrameLayout.LayoutParams
                lp.leftMargin = dp(8) + bars.left
                lp.rightMargin = dp(8) + bars.right
                lp.bottomMargin = dp(8) + maxOf(bars.bottom, ime.bottom)
                sheet.layoutParams = lp
                insets
            }
            root.requestApplyInsets()
        }

        setContentView(root)
        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { leave() }
        }
        loadName()
        if (state == null && intent.getBooleanExtra("voice", false)) voice()
        else PhoneControlHost.explainScreenBall(this)
    }

    override fun onStart() {
        super.onStart()
        ScreenChats.screenChatVisible.value = true
    }

    override fun onStop() {
        ScreenChats.screenChatVisible.value = false
        super.onStop()
    }

    /** The sheet has one instance in its own task, so a second capture arrives here while a draft may be open. */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (sending) {
            discardImage(arrivedWhileSending)
            arrivedWhileSending = intent
            return
        }
        accept(intent)
    }

    private fun accept(intent: Intent) {
        draft = draft.copy(text = text.text.toString())
        receive(intent)
        text.setText(draft.text)
        text.setSelection(text.length())
        showCapture()
        if (intent.getBooleanExtra("voice", false)) voice()
    }

    override fun onSaveInstanceState(state: Bundle) {
        super.onSaveInstanceState(state)
        state.putString("bot", selected)
        state.putString("text", text.text.toString())
        state.putString("captured", draft.captured)
        state.putString("image", draft.image)
        state.putString("source", draft.source)
        state.putString("problem", problem?.name)
    }

    private fun imageFile(name: String) = File(cacheDir, name)

    private fun discardImage(intent: Intent?) {
        screenImageName(intent?.getStringExtra("capture"))?.let { imageFile(it).delete() }
    }

    private fun receive(intent: Intent) {
        val previous = draft.image
        val image = screenImageName(intent.getStringExtra("capture"))?.takeIf { imageFile(it).isFile }
        draft = draft.receive(intent.getStringExtra("text").orEmpty(), image, intent.getStringExtra("source").orEmpty())
        problem = ScreenCaptureProblem.entries.firstOrNull { it.name == intent.getStringExtra("problem") }
        if (previous != null && previous != draft.image) imageFile(previous).delete()
    }

    private fun showCapture() {
        val image = draft.image?.let(::imageFile)
        imageChipRow.visibility = if (image != null) View.VISIBLE else View.GONE
        if (image != null) {
            val label = formatScreenSource(draft.source)
            imageLabel.text = "${if (label.isEmpty()) "" else "$label · "}screen.jpg (${(image.length() / 1024L).coerceAtLeast(1L)} KB)"
        }
        noticeView.text = when (problem) {
            ScreenCaptureProblem.UNREADABLE -> getString(R.string.pc_ball_unavailable)
            ScreenCaptureProblem.NO_IMAGE -> getString(R.string.pc_ball_no_image)
            ScreenCaptureProblem.NEEDS_ANDROID_14 -> tr("截图需要 Android 14 或更高版本。", "Screenshots need Android 14 or later.")
            null -> ""
        }
        noticeView.visibility = if (problem == null) View.GONE else View.VISIBLE
        when {
            problem != null -> setStatus(tr("抓屏不完整", "Incomplete capture"), AlookTone.WARNING)
            image != null -> setStatus(tr("含截图", "Screenshot"), AlookTone.ACTIVE)
            draft.captured.isNotBlank() -> setStatus(tr("已抓屏", "Captured"), AlookTone.ACTIVE)
            else -> statusPill.visibility = View.GONE
        }
    }

    /** Back and a tap outside return to the captured app. Text the user wrote stays for the next opening. */
    private fun leave() {
        val current = text.text.toString()
        if (!sending && current.isNotBlank() && current != draft.captured && moveTaskToBack(true)) return
        finish()
    }

    @Deprecated("System back bridge")
    override fun onBackPressed() = leave()

    private fun refreshEditorMeta() {
        val current = text.text.toString()
        val length = current.length
        counterView.text = formatCompactCounter(length)
        counterView.setTextColor(if (length > SCREEN_CHAT_MAX_CHARS) palette.danger else palette.mutedForeground)
        AlookUi.styleChip(taskChip, palette, current.trimStart().startsWith(PHONE_TASK_PREFIX))
    }

    private fun setStatus(message: String, tone: AlookTone) {
        statusPill.visibility = View.VISIBLE
        AlookUi.updatePill(statusPill, palette, message, tone)
    }

    private fun setSendingState(active: Boolean) {
        sending = active
        text.isEnabled = !active
        sendButton.text = if (active) tr("发送中", "Sending") else getString(R.string.pc_ball_send)
        AlookUi.styleButton(sendButton, palette, "primary", enabled = !active)
        AlookUi.styleButton(voiceButton, palette, "secondary", enabled = !active)
    }

    private fun loadName() {
        Thread {
            runCatching { ScreenChats.ownBots(PersonalApi()) }.onSuccess { bots ->
                val saved = bots.firstOrNull { it.getString("id") == selected }
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    botButton.text = saved?.let { "${it.getString("name")} ▾" } ?: tr("选择助手 ▾", "Select Bot ▾")
                    if (saved == null) selected = null
                }
            }.onFailure {
                runOnUiThread {
                    if (!isFinishing && !isDestroyed) setStatus(tr("网络异常", "Network error"), AlookTone.WARNING)
                }
            }
        }.start()
    }

    private fun choose() {
        if (sending) return
        Thread {
            runCatching { ScreenChats.ownBots(PersonalApi()) }.onSuccess { bots ->
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    val items = bots.map { obj ->
                        AlookBotItem(
                            id = obj.getString("id"),
                            name = obj.getString("name"),
                            subtitle = obj.optString("description").ifBlank { tr("本人私聊助手", "Personal DM bot") },
                            online = true,
                        )
                    }
                    val defaultId = ScreenBotPreference.id(this)
                    AlookUi.showBotPicker(
                        activity = this,
                        title = tr("切换助手", "Switch Bot"),
                        bots = items,
                        selectedId = selected,
                        defaultId = defaultId,
                        showDefaultToggle = true,
                        initialRememberDefault = defaultId == null,
                    ) { picked, rememberDefault ->
                        val raw = bots.firstOrNull { it.getString("id") == picked.id }
                        selected = picked.id
                        botButton.text = "${picked.name} ▾"
                        if (rememberDefault && raw != null) ScreenBotPreference.save(this, raw)
                    }
                }
            }.onFailure {
                runOnUiThread {
                    if (!isFinishing && !isDestroyed) setStatus(tr("无法读取助手", "Failed to load bots"), AlookTone.WARNING)
                }
            }
        }.start()
    }

    private fun voice() {
        if (sending) return
        try {
            startActivityForResult(
                Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE, if (AlookLocale.isChinese(this)) "zh-CN" else "en-US"),
                10,
            )
        } catch (_: android.content.ActivityNotFoundException) {
            setStatus(tr("无语音服务", "No voice input"), AlookTone.WARNING)
        }
    }

    @Deprecated("Activity result bridge")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == 10 && resultCode == RESULT_OK) {
            data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.let { spoken ->
                if (text.text.isNotEmpty()) text.append("\n$spoken") else text.setText(spoken)
                text.setSelection(text.length())
            }
        }
    }

    private fun send() {
        if (sending) return
        val target = selected ?: return choose()
        val content = text.text.toString().trim()
        val image = draft.image?.let(::imageFile)
        if (image != null && !image.isFile) {
            draft = draft.copy(image = null)
            problem = ScreenCaptureProblem.NO_IMAGE
            showCapture()
            return
        }
        if (content.isEmpty() && image == null) {
            setStatus(tr("请输入内容", "Enter a message"), AlookTone.WARNING)
            return
        }
        if (content.length > SCREEN_CHAT_MAX_CHARS) {
            setStatus(tr("超出字数上限", "Too long"), AlookTone.DANGER)
            return
        }
        setSendingState(true)
        setStatus(tr("发送中", "Sending"), AlookTone.ACTIVE)
        val app = applicationContext
        Thread {
            val sent = runCatching {
                val payload = if (content.startsWith(PHONE_TASK_PREFIX)) content else "[Alook 快聊]\n$content"
                ScreenChats.send(PersonalApi(), target, payload, image?.readBytes())
            }.isSuccess
            Handler(app.mainLooper).post {
                if (sent || isFinishing) image?.delete()
                if (isFinishing || isDestroyed) {
                    // The sheet was closed while sending, so the result has to reach the user another way.
                    Toast.makeText(app, if (sent) tr("已发送", "Sent") else tr("快聊发送未确认，请查看会话记录", "Quick chat not confirmed. Check the conversation."), Toast.LENGTH_LONG).show()
                    return@post
                }
                setSendingState(false)
                if (sent) {
                    draft = ScreenDraft()
                    problem = null
                    text.setText("")
                }
                val next = arrivedWhileSending
                arrivedWhileSending = null
                if (next != null) accept(next)
                if (!sent) setStatus(tr("发送未确认", "Send unconfirmed"), AlookTone.DANGER)
                else {
                    Toast.makeText(app, tr("已发送", "Sent"), Toast.LENGTH_SHORT).show()
                    if (next == null) finish()
                }
            }
        }.start()
    }

    override fun onDestroy() {
        if (isFinishing) {
            ScreenChats.draftOpen = false
            if (!sending) draft.image?.let { imageFile(it).delete() }
            discardImage(arrivedWhileSending)
        }
        super.onDestroy()
    }
}
