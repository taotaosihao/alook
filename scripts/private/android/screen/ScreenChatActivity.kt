package ai.alook.android

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.speech.RecognizerIntent
import android.text.Editable
import android.text.InputFilter
import android.text.TextUtils
import android.text.TextWatcher
import android.text.util.Linkify
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedDispatcher
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

internal const val SCREEN_CHAT_MAX_CHARS = 20_000
private const val REPLY_WAIT_MS = 180_000L

/** One send. Repeating the same content reuses the key, so the server stores it only once. */
internal class ScreenAttempt(val input: List<Any?>) {
    val key: String = UUID.randomUUID().toString()
    var attachment: String? = null
}

/** How long to wait before asking for new messages again. */
internal fun pollDelay(awaitingReply: Boolean, failures: Int): Long =
    if (failures > 0) (2_500L shl failures.coerceAtMost(4)).coerceAtMost(30_000L) else if (awaitingReply) 2_500L else 10_000L

/** Finishes even when the quick window is closed right after sending. */
private val sendScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

class ScreenChatActivity : Activity() {
    private lateinit var palette: AlookPalette
    private lateinit var root: FrameLayout
    private lateinit var sheet: LinearLayout
    private lateinit var tabs: FrameLayout
    private lateinit var botButton: TextView
    private lateinit var notice: TextView
    private lateinit var messageScroll: ScrollView
    private lateinit var messageList: LinearLayout
    private lateinit var card: LinearLayout
    private lateinit var cardTitle: TextView
    private lateinit var cardPreview: TextView
    private lateinit var cardImage: ImageView
    private lateinit var attachButton: TextView
    private lateinit var prompts: LinearLayout
    private lateinit var text: EditText
    private lateinit var shotButton: TextView
    private lateinit var voiceButton: TextView
    private lateinit var sendButton: TextView

    private val scope = MainScope()
    private val api = PersonalApi()
    private var owner: String? = null
    private var bots: List<JSONObject> = emptyList()
    private var selected: String? = null
    private var channel: String? = null
    private var lines: List<ScreenLine>? = null
    private var sentText: String? = null
    private var awaitingAfter = -1L
    private var awaitingUntil = 0L
    private var draft = ScreenDraft()
    private var window = -1
    private var capture = 0L
    private var reading = false
    private var note = false
    private var noteSaved = false
    private var sending = false
    private var attempt: ScreenAttempt? = null
    private var polling: Job? = null
    private var insetTop = 0
    private var insetBottom = 0
    private var insetLeft = 0
    private var insetRight = 0

    private val prefs get() = getSharedPreferences("screen_bot", Context.MODE_PRIVATE)
    private var attachPage: Boolean
        get() = prefs.getBoolean("attach", true)
        set(value) = prefs.edit().putBoolean("attach", value).apply()
    private val attached get() = note || attachPage
    private val awaiting get() = System.currentTimeMillis() < awaitingUntil

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AlookLocale.wrap(newBase))
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        palette = alookPalette()
        ScreenChats.forContext(this).draftOpen = true
        build()
        if (state != null) {
            selected = state.getString("bot")
            note = state.getBoolean("note")
            window = state.getInt("window", -1)
            draft = ScreenDraft(
                state.getString("text").orEmpty(),
                state.getBundle("context")?.toScreenContext(),
                screenImageName(state.getString("image"))?.takeIf { imageFile(it).isFile },
            )
        } else {
            selected = ScreenBotPreference.id(this)
            receive(intent)
        }
        text.setText(draft.text)
        text.setSelection(text.length())
        botButton.text = botLabel(ScreenBotPreference.name(this).takeIf { selected != null })
        render()
        setContentView(root)
        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { leave() }
        }
        scope.launch {
            ScreenChats.late.collect { late ->
                if (late == null || late.capture != capture || !reading) return@collect
                finishReading(late)
            }
        }
        scope.launch { loadBots() }
        if (state == null && intent.getBooleanExtra("voice", false)) voice()
        else PhoneControlHost.explainScreenBall(this)
    }

    private fun finishReading(late: LateText) {
        ScreenChats.late.value = null
        reading = false
        draft = draft.copy(context = draft.context?.copy(text = late.text))
        renderCard()
    }

    override fun onStart() {
        super.onStart()
        ScreenChats.screenChatVisible.value = true
        startPolling()
    }

    override fun onStop() {
        polling?.cancel()
        ScreenChats.screenChatVisible.value = false
        super.onStop()
    }

    /** The sheet has one instance in its own task, so a second capture arrives here while a draft may be open. */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        receive(intent)
        render()
        if (intent.getBooleanExtra("voice", false)) voice()
    }

    override fun onSaveInstanceState(state: Bundle) {
        super.onSaveInstanceState(state)
        state.putString("bot", selected)
        state.putBoolean("note", note)
        state.putInt("window", window)
        state.putString("text", text.text.toString())
        state.putString("image", draft.image)
        state.putBundle("context", draft.context?.toBundle())
    }

    private fun imageFile(name: String) = File(cacheDir, name)

    private fun receive(intent: Intent) {
        note = intent.getBooleanExtra("note", false)
        noteSaved = false
        if (!intent.getBooleanExtra("captured", false)) return
        window = intent.getIntExtra("window", -1)
        capture = intent.getLongExtra("capture", 0L)
        reading = intent.getBooleanExtra("reading", false)
        val context = intent.getBundleExtra("context")?.toScreenContext()
        val image = screenImageName(intent.getStringExtra("image"))?.takeIf { imageFile(it).isFile }
        val previous = draft.image
        draft = draft.receive(context, image)
        if (previous != null && previous != draft.image && !sending) imageFile(previous).delete()
        ScreenChats.late.value?.takeIf { reading && it.capture == capture }?.let(::finishReading)
        say(if (context == null && image == null) getString(R.string.pc_ball_unavailable) else null)
    }

    // region Layout

    private fun label(size: Float, color: Int, medium: Boolean = false) = TextView(this).apply {
        setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
        typeface = if (medium) AlookUi.mediumTypeface else AlookUi.regularTypeface
        setTextColor(color)
    }

    private fun row(vararg padding: Int) = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(padding[0]), dp(padding[1]), dp(padding[2]), dp(padding[3]))
    }

    private fun smallButton(name: String, action: () -> Unit) = label(13f, palette.foreground, medium = true).apply {
        text = name
        gravity = Gravity.CENTER
        minimumHeight = dp(44)
        minimumWidth = dp(44)
        setPadding(dp(12), 0, dp(12), 0)
        background = AlookUi.ripple(Color.TRANSPARENT, dpF(10f), palette.ripple)
        setOnClickListener { action() }
    }

    private fun build() {
        root = FrameLayout(this).apply { setOnClickListener { leave() } }
        sheet = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = AlookUi.rounded(palette.canvas, dpF(22f), palette.border, dp(1).coerceAtLeast(1))
            elevation = dpF(12f)
            isClickable = true
        }
        sheet.addView(dragHandle())

        tabs = FrameLayout(this)
        botButton = label(13f, palette.foreground, medium = true).apply {
            gravity = Gravity.CENTER_VERTICAL or Gravity.END
            minimumHeight = dp(44)
            setSingleLine()
            ellipsize = TextUtils.TruncateAt.END
            setPadding(dp(8), 0, dp(8), 0)
            background = AlookUi.ripple(Color.TRANSPARENT, dpF(10f), palette.ripple)
            setOnClickListener { choose() }
        }
        val expandButton = ImageView(this).apply {
            setImageResource(R.drawable.ic_expand)
            setColorFilter(palette.foreground)
            scaleType = ImageView.ScaleType.CENTER
            contentDescription = tr("在 Alook 中打开", "Open in Alook")
            background = AlookUi.ripple(Color.TRANSPARENT, dpF(10f), palette.ripple)
            setOnClickListener { expand() }
        }
        val closeButton = label(15f, palette.mutedForeground).apply {
            text = "✕"
            gravity = Gravity.CENTER
            contentDescription = tr("关闭", "Close")
            background = AlookUi.ripple(Color.TRANSPARENT, dpF(10f), palette.ripple)
            setOnClickListener { finish() }
        }
        sheet.addView(row(12, 0, 6, 4).apply {
            addView(tabs, LinearLayout.LayoutParams(dp(148), WRAP_CONTENT))
            addView(botButton, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            addView(expandButton, LinearLayout.LayoutParams(dp(44), dp(44)))
            addView(closeButton, LinearLayout.LayoutParams(dp(44), dp(44)))
        })

        messageList = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(4), dp(14), dp(8))
        }
        messageScroll = ScrollView(this).apply {
            isVerticalScrollBarEnabled = false
            addView(messageList, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        }
        sheet.addView(messageScroll, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))

        notice = label(13f, palette.warning).apply { setPadding(dp(16), dp(2), dp(16), dp(6)) }
        sheet.addView(notice)
        sheet.addView(contextCard(), LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { setMargins(dp(12), 0, dp(12), dp(8)) })
        prompts = row(12, 0, 12, 8)
        for ((name, prompt) in listOf(
            tr("总结", "Summarize") to tr("总结一下这个页面", "Summarize this page"),
            tr("解释", "Explain") to tr("解释一下这个页面在讲什么", "Explain what this page is about"),
            tr("翻译", "Translate") to tr("把这个页面翻译成中文", "Translate this page into English"),
        )) prompts.addView(AlookUi.chip(this, palette, name) { send(prompt) }, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginEnd = dp(8) })
        sheet.addView(prompts)

        text = AlookUi.inputField(this, palette, "", minLines = 1).apply {
            background = AlookUi.rounded(palette.card, dpF(12f), palette.border, dp(1).coerceAtLeast(1))
            maxLines = 5
            minimumHeight = dp(46)
            setPadding(dp(12), dp(10), dp(12), dp(10))
            filters = arrayOf(InputFilter.LengthFilter(SCREEN_CHAT_MAX_CHARS))
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                override fun afterTextChanged(s: Editable?) = renderActions()
            })
        }
        sheet.addView(text, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { setMargins(dp(12), 0, dp(12), 0) })

        shotButton = smallButton(tr("截图", "Screenshot")) { takeScreenshot() }
        voiceButton = smallButton(tr("语音", "Voice")) { voice() }
        sendButton = AlookUi.button(this, palette, "", style = "primary") { send(null) }.apply {
            minimumHeight = dp(44)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setPadding(dp(18), 0, dp(18), 0)
        }
        sheet.addView(row(6, 4, 12, 8).apply {
            addView(shotButton)
            addView(voiceButton)
            addView(View(this@ScreenChatActivity), LinearLayout.LayoutParams(0, 1, 1f))
            addView(sendButton)
        })

        root.addView(sheet, FrameLayout.LayoutParams(MATCH_PARENT, dp(320), Gravity.BOTTOM))
        root.addOnLayoutChangeListener { _, _, top, _, bottom, _, oldTop, _, oldBottom ->
            if (bottom - top != oldBottom - oldTop) root.post { resize() }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            root.setOnApplyWindowInsetsListener { _, insets ->
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                insetTop = bars.top
                insetLeft = bars.left
                insetRight = bars.right
                insetBottom = maxOf(bars.bottom, insets.getInsets(WindowInsets.Type.ime()).bottom)
                resize()
                insets
            }
            root.requestApplyInsets()
        }
    }

    private fun contextCard(): View {
        card = row(10, 4, 4, 4).apply {
            background = AlookUi.rounded(palette.secondary, dpF(12f), palette.border, dp(1).coerceAtLeast(1))
        }
        cardImage = ImageView(this).apply {
            scaleType = ImageView.ScaleType.CENTER_CROP
            background = AlookUi.rounded(palette.muted, dpF(6f))
            clipToOutline = true
            contentDescription = tr("截图", "Screenshot")
        }
        card.addView(cardImage, LinearLayout.LayoutParams(dp(36), dp(44)).apply { marginEnd = dp(10) })
        cardTitle = label(12.5f, palette.foreground, medium = true).apply { setSingleLine(); ellipsize = TextUtils.TruncateAt.END }
        cardPreview = label(12f, palette.mutedForeground).apply { setSingleLine(); ellipsize = TextUtils.TruncateAt.END }
        card.addView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(cardTitle)
            addView(cardPreview)
            setOnClickListener { previewContext() }
        }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        attachButton = smallButton("") {
            attachPage = !attachPage
            renderCard()
        }
        card.addView(attachButton)
        card.addView(smallButton("✕") {
            if (sending) return@smallButton
            draft.image?.let { imageFile(it).delete() }
            draft = draft.copy(context = null, image = null)
            reading = false
            renderCard()
        }.apply { contentDescription = tr("移除页面内容", "Remove page content") })
        return card
    }

    private fun previewContext() {
        val context = draft.context?.takeIf { !it.isEmpty } ?: return
        android.app.AlertDialog.Builder(this)
            .setTitle(context.label.ifBlank { tr("附带的内容", "Attached content") })
            .setMessage(listOf(context.url, context.text).filter { it.isNotBlank() }.joinToString("\n\n"))
            .setPositiveButton(tr("知道了", "Got it"), null)
            .show()
    }

    /** Swipe up to continue in Alook, swipe down to close. */
    @android.annotation.SuppressLint("ClickableViewAccessibility")
    private fun dragHandle(): View {
        val distance = dp(40).coerceAtLeast(ViewConfiguration.get(this).scaledTouchSlop)
        var from = 0f
        return FrameLayout(this).apply {
            contentDescription = tr("上滑在 Alook 中打开，下滑关闭", "Swipe up to open in Alook, swipe down to close")
            addView(
                View(this@ScreenChatActivity).apply { background = AlookUi.rounded(palette.border, dpF(99f)) },
                FrameLayout.LayoutParams(dp(34), dp(4), Gravity.CENTER),
            )
            minimumHeight = dp(24)
            setOnTouchListener { _, event ->
                val moved = event.rawY - from
                when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> from = event.rawY
                    MotionEvent.ACTION_MOVE -> sheet.translationY = moved.coerceAtLeast(-distance.toFloat())
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                        sheet.translationY = 0f
                        if (event.actionMasked == MotionEvent.ACTION_UP) when {
                            moved <= -distance -> expand()
                            moved >= distance -> leave()
                        }
                    }
                }
                true
            }
        }
    }

    private fun resize() {
        if (root.height == 0) return
        val available = root.height - insetTop - insetBottom - dp(16)
        val height = floatingSheetHeight(root.height, available, dp(330), conversing = !note && (sentText != null || awaitingAfter >= 0))
        val params = sheet.layoutParams as FrameLayout.LayoutParams
        if (params.height == height && params.bottomMargin == dp(8) + insetBottom && params.leftMargin == dp(8) + insetLeft) return
        params.height = height
        params.setMargins(dp(8) + insetLeft, 0, dp(8) + insetRight, dp(8) + insetBottom)
        sheet.layoutParams = params
        scrollToEnd()
    }

    // endregion
    // region Rendering

    private fun botLabel(name: String?) = "${name ?: tr("选择助手", "Select bot")} ▾"

    private fun render() {
        tabs.removeAllViews()
        tabs.addView(AlookUi.segmentedTabs(this, palette, tr("对话", "Chat"), tr("记一下", "Note"), selectedRight = note) { right ->
            if (sending) return@segmentedTabs
            note = right
            noteSaved = false
            say(null)
            render()
            if (!right) startPolling()
        }.apply { (layoutParams as LinearLayout.LayoutParams).bottomMargin = 0 })
        text.hint = if (note) tr("想记的内容，可留空只收藏页面", "What to note, or leave empty to save the page") else tr("问点什么…", "Ask something…")
        renderCard()
        renderMessages()
        resize()
    }

    private fun renderCard() {
        val context = draft.context
        val image = draft.image?.let(::imageFile)
        card.visibility = if (context == null && image == null) View.GONE else View.VISIBLE
        cardTitle.text = context?.label?.ifBlank { null } ?: if (context?.kind == CONTEXT_SHARED) tr("分享的内容", "Shared content") else tr("当前页面", "Current page")
        val body = listOf(context?.url.orEmpty(), context?.text.orEmpty().replace(Regex("\\s+"), " ")).filter { it.isNotBlank() }.joinToString(" · ")
        cardPreview.text = when {
            reading -> tr("正在识别文字…", "Reading text…")
            body.isNotEmpty() -> body.take(200)
            image != null -> tr("仅截图", "Screenshot only")
            else -> tr("没有读到文字，可点「截图」", "No text found. Try Screenshot")
        }
        cardImage.visibility = if (image == null) View.GONE else View.VISIBLE
        if (image != null) cardImage.setImageBitmap(BitmapFactory.decodeFile(image.path, BitmapFactory.Options().apply { inSampleSize = 8 }))
        else cardImage.setImageDrawable(null)
        attachButton.visibility = if (note) View.GONE else View.VISIBLE
        attachButton.text = if (attachPage) tr("已附带", "Attached") else tr("不附带", "Not attached")
        attachButton.setTextColor(if (attachPage) palette.accent else palette.mutedForeground)
        cardTitle.alpha = if (attached) 1f else 0.5f
        cardPreview.alpha = cardTitle.alpha
        cardImage.alpha = cardTitle.alpha
        renderActions()
    }

    private fun renderActions() {
        val current = text.text.toString()
        val hasPage = draft.context?.isEmpty == false || draft.image != null
        prompts.visibility = if (!note && attached && hasPage && current.isBlank() && !sending) View.VISIBLE else View.GONE
        shotButton.visibility = if (window >= 0 && Build.VERSION.SDK_INT >= 34 && draft.image == null) View.VISIBLE else View.GONE
        voiceButton.isEnabled = !sending
        shotButton.isEnabled = !sending
        sendButton.text = when {
            sending -> tr("发送中", "Sending")
            note -> tr("交给助手整理", "Give to bot")
            else -> getString(R.string.pc_ball_send)
        }
        AlookUi.styleButton(sendButton, palette, "primary", enabled = !sending && (reading && attached || draft.copy(text = current).sendable(attached)))
    }

    private fun renderMessages() {
        messageList.removeAllViews()
        if (note) {
            messageList.addView(AlookUi.bodyText(this, palette, if (noteSaved) tr("已交给助手整理，原文已保存。", "The bot is organizing it. The original is saved.")
                else tr("助手会拟标题、提炼要点、打标签，再存进笔记。", "A bot writes the title, key points and tags, then saves it to Notes.")))
            messageList.addView(smallButton(tr("打开笔记", "Open Notes")) {
                startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(PHONE_TOOL_WEB_PAGE, PhoneToolWebPage.NOTES.name))
                leave()
            }.apply { setTextColor(palette.accent); setPadding(0, 0, dp(12), 0) }, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
            return
        }
        val shown = lines
        for (line in shown.orEmpty()) messageList.addView(bubble(line))
        sentText?.let { messageList.addView(bubble(ScreenLine(0, ScreenSpeaker.ME, it, tr("发送中", "Sending")))) }
        val status = when {
            sentText == null && awaiting -> tr("正在回复…", "Replying…")
            shown == null && selected != null && sentText == null -> tr("正在加载对话…", "Loading conversation…")
            shown?.isEmpty() == true && sentText == null -> tr("直接问，或让助手看看当前页面。", "Ask anything, or have your bot look at this page.")
            else -> null
        }
        status?.let { messageList.addView(label(13f, palette.mutedForeground).apply { text = it; setPadding(0, dp(6), 0, dp(4)) }) }
        scrollToEnd()
    }

    private fun bubble(line: ScreenLine): View {
        val mine = line.speaker == ScreenSpeaker.ME
        val quiet = line.speaker == ScreenSpeaker.AUTOMATIC
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            if (mine) {
                background = AlookUi.rounded(palette.secondary, dpF(14f))
                setPadding(dp(12), dp(8), dp(12), dp(8))
            }
        }
        if (line.text.isNotEmpty()) column.addView(label(if (quiet) 12.5f else 14.5f, if (quiet) palette.mutedForeground else palette.foreground).apply {
            autoLinkMask = Linkify.WEB_URLS
            text = line.text
            setLinkTextColor(palette.accent)
            setLineSpacing(0f, 1.3f)
            setTextIsSelectable(true)
        })
        if (line.attached.isNotEmpty()) column.addView(label(12f, palette.mutedForeground).apply { text = line.attached })
        return FrameLayout(this).apply {
            setPadding(if (mine) dp(48) else 0, dp(4), 0, dp(4))
            addView(column, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, if (mine) Gravity.END else Gravity.START))
        }
    }

    private fun scrollToEnd() = messageScroll.post { messageScroll.scrollTo(0, messageList.height) }

    private fun say(message: String?, tone: AlookTone = AlookTone.WARNING) {
        notice.text = message
        notice.setTextColor(palette.toneForeground(tone))
        notice.visibility = if (message == null) View.GONE else View.VISIBLE
    }

    // endregion
    // region Conversation

    private suspend fun <T> online(action: () -> T): Result<T> = withContext(Dispatchers.IO) {
        try {
            Result.success(action())
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    private suspend fun loadBots(): Boolean {
        online { ScreenChats.ownerId(api) to ScreenChats.ownBots(api) }.onSuccess { (id, own) ->
            owner = id
            bots = own
            val bot = own.firstOrNull { it.getString("id") == selected } ?: own.singleOrNull()
            selected = bot?.getString("id")
            botButton.text = botLabel(bot?.getString("name"))
            startPolling()
            renderMessages()
            return true
        }
        say(tr("连不上 Alook，请检查网络和登录。", "Can’t reach Alook. Check your network and sign-in."))
        return false
    }

    private fun startPolling() {
        polling?.cancel()
        val bot = selected ?: return
        val me = owner ?: return
        if (note || !ScreenChats.screenChatVisible.value) return
        polling = scope.launch {
            var failures = 0
            while (isActive) {
                online {
                    val target = channel ?: ScreenChats.openChannel(api, bot)
                    target to conversationLines(ScreenChats.messages(api, target), me)
                }.onSuccess { (target, next) ->
                    failures = 0
                    channel = target
                    if (awaitingAfter >= 0 && next.any { it.speaker == ScreenSpeaker.BOT && it.seq > awaitingAfter }) awaitingUntil = 0L
                    if (next != lines) {
                        lines = next
                        renderMessages()
                    }
                }.onFailure { failures++ }
                delay(pollDelay(awaiting, failures))
                if (!awaiting && awaitingUntil > 0) {
                    awaitingUntil = 0L
                    renderMessages()
                }
            }
        }
    }

    private fun choose() {
        if (sending) return
        scope.launch {
            if (bots.isEmpty() && !loadBots()) return@launch
            val items = bots.map { bot ->
                AlookBotItem(bot.getString("id"), bot.getString("name"), bot.optString("description").ifBlank { tr("本人私聊助手", "Personal DM bot") })
            }
            val defaultId = ScreenBotPreference.id(this@ScreenChatActivity)
            AlookUi.showBotPicker(
                activity = this@ScreenChatActivity,
                title = tr("切换助手", "Switch Bot"),
                bots = items,
                selectedId = selected,
                defaultId = defaultId,
                showDefaultToggle = true,
                initialRememberDefault = defaultId == null,
            ) { picked, rememberDefault ->
                if (rememberDefault) bots.firstOrNull { it.getString("id") == picked.id }?.let { ScreenBotPreference.save(this@ScreenChatActivity, it) }
                botButton.text = botLabel(picked.name)
                if (picked.id != selected) {
                    selected = picked.id
                    channel = null
                    lines = null
                    awaitingAfter = -1
                    awaitingUntil = 0
                    render()
                }
                startPolling()
            }
        }
    }

    private fun send(prompt: String?) {
        if (sending) return
        val bot = selected ?: return choose()
        val content = prompt ?: text.text.toString().trim()
        val withPage = attached
        val image = draft.image.takeIf { withPage }
        val asNote = note
        if (!reading && !draft.copy(text = content).sendable(withPage)) return
        sending = true
        say(null)
        if (!asNote) sentText = content.ifEmpty { draft.context?.label.orEmpty() }
        render()
        val app = applicationContext
        val waiting = capture.takeIf { reading && withPage }
        sendScope.launch {
            if (waiting != null) {
                withTimeoutOrNull(4_000) { while (reading && ScreenChats.late.value?.capture != waiting) delay(50) }
                ScreenChats.late.value?.takeIf { it.capture == waiting }?.let(::finishReading)
                reading = false
            }
            val page = draft.context.takeIf { withPage }
            val input = listOf(bot, content, page, image, asNote)
            val current = attempt?.takeIf { it.input == input } ?: ScreenAttempt(input).also { attempt = it }
            val result = if (!draft.copy(text = content).sendable(withPage)) Result.failure(IllegalStateException()) else online {
                val target = channel ?: ScreenChats.openChannel(api, bot)
                val bytes = image?.let { imageFile(it).readBytes() }
                if (bytes != null && current.attachment == null) current.attachment = ScreenChats.upload(api, target, "screen.jpg", "image/jpeg", bytes)
                val files = JSONArray().apply { current.attachment?.let(::put) }
                if (asNote) ScreenChats.note(api, bot, target, content, page, files, current.key)
                else ScreenChats.post(api, target, content, page, files, current.key)
            }
            sending = false
            sentText = null
            val closed = isFinishing || isDestroyed
            if (closed || result.isSuccess) image?.let { imageFile(it).delete() }
            if (closed) {
                Toast.makeText(app, when {
                    result.isFailure -> tr("没有确认发出，请查看会话记录", "Not confirmed. Check the conversation.")
                    asNote -> tr("已交给助手整理", "The bot is organizing it")
                    else -> tr("已发送", "Sent")
                }, Toast.LENGTH_LONG).show()
                return@launch
            }
            result.onSuccess { reply ->
                attempt = null
                draft = ScreenDraft(image = draft.image?.takeIf { it != image }, context = draft.context?.takeIf { it != page })
                if (prompt == null && text.text.toString().trim() == content) text.setText("")
                if (asNote) {
                    noteSaved = true
                    if (reply.isNull("message")) say(tr("原文已保存，但没有送到助手。可在笔记里点「重新整理」。", "The original is saved, but the bot did not get it. Choose Organize again in Notes."))
                } else {
                    awaitingAfter = reply.optLong("seq", -1)
                    awaitingUntil = System.currentTimeMillis() + REPLY_WAIT_MS
                    startPolling()
                }
            }.onFailure {
                if (prompt != null) text.setText(prompt)
                say(if (page?.isEmpty != false && content.isEmpty() && image == null) tr("没有读到页面内容，可点「截图」再发。", "No page content found. Try Screenshot.")
                    else tr("没有确认发出。再点一次即可，不会重复发送。", "Not confirmed. Send again; it will not be duplicated."), AlookTone.DANGER)
            }
            render()
        }
    }

    // endregion

    private fun takeScreenshot() {
        if (sending) return
        shotButton.isEnabled = false
        scope.launch {
            val jpeg = ScreenChats.screenshot(window)
            shotButton.isEnabled = true
            if (jpeg == null) return@launch say(getString(R.string.pc_ball_no_image))
            val file = withContext(Dispatchers.IO) { File.createTempFile("screen-", ".jpg", cacheDir).also { it.writeBytes(jpeg) } }
            draft = draft.copy(image = file.name)
            attachPage = true
            say(null)
            renderCard()
        }
    }

    /** Continues in the full app with the same conversation. Typed text moves along. */
    private fun expand() {
        val typed = text.text.toString().trim()
        val bot = selected
        if (sending || bot == null) return if (bot == null) choose() else Unit
        scope.launch {
            val target = channel ?: online { ScreenChats.openChannel(api, bot) }.getOrNull()
                ?: return@launch say(tr("连不上 Alook，请检查网络和登录。", "Can’t reach Alook. Check your network and sign-in."))
            if (typed.isNotEmpty() && attached && (draft.context?.isEmpty == false || draft.image != null)) {
                Toast.makeText(this@ScreenChatActivity, tr("文字已带过去，页面内容和截图没有带过去", "Your text moved along. Page content and the screenshot did not."), Toast.LENGTH_LONG).show()
            }
            ScreenChats.openConversation(this@ScreenChatActivity, target, typed)
            finish()
        }
    }

    /** Back and a tap outside return to the captured app. Text the user wrote stays for the next opening. */
    private fun leave() {
        if (!sending && text.text.isNotBlank() && moveTaskToBack(true)) return
        finish()
    }

    @Deprecated("System back bridge")
    override fun onBackPressed() = leave()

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
            say(tr("这部手机没有语音输入服务。", "This phone has no voice input service."))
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

    override fun onDestroy() {
        scope.cancel()
        if (isFinishing) {
            ScreenChats.draftOpen = false
            if (!sending) draft.image?.let { imageFile(it).delete() }
        }
        super.onDestroy()
    }
}
