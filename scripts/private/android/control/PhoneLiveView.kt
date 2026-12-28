package ai.alook.android

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What the owner can do with the virtual display now. */
internal enum class PhoneNext {
    REVIEW, TAKE_OVER, GIVE_BACK;

    fun label(context: Context): String = when (this) {
        REVIEW -> context.tr("去确认", "Review")
        TAKE_OVER -> context.getString(handoffLabel(PhoneDisplayState.Move.TO_MAIN))
        GIVE_BACK -> context.getString(handoffLabel(PhoneDisplayState.Move.TO_VIRTUAL))
    }

    fun run(context: Context) {
        val display = PhoneControlService.current?.display
        when (this) {
            REVIEW -> PhoneControlHost.openPendingReview(context)
            TAKE_OVER -> display?.takeOver()
            GIVE_BACK -> display?.giveBack()
        }
    }

    companion object {
        fun of(state: PhoneDisplayState, reviewing: Boolean): PhoneNext? = when {
            reviewing -> REVIEW
            state.handoff == PhoneDisplayState.Move.TO_MAIN -> TAKE_OVER
            state.handoff == PhoneDisplayState.Move.TO_VIRTUAL -> GIVE_BACK
            else -> null
        }
    }
}

/** The virtual display as the owner may see it on this phone. Null when there is no picture at the moment. */
internal suspend fun ownerFrame(maxEdge: Int): Bitmap? = try {
    PhoneControlService.current?.display?.capture(forOwner = true, maxEdge)?.let { bytes ->
        withContext(Dispatchers.Default) { BitmapFactory.decodeByteArray(bytes, 0, bytes.size) }
    }
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (_: Exception) {
    null
}

/** The virtual display on the phone itself: the picture, the last steps, and the way to take over. Nothing leaves the phone here. */
internal class PhoneLiveView(private val activity: Activity, private val palette: AlookPalette) {
    private val picture = ImageView(activity).apply {
        scaleType = ImageView.ScaleType.FIT_CENTER
        contentDescription = activity.tr("虚拟屏画面", "Virtual display")
    }
    private val message = AlookUi.bodyText(activity, palette, "").apply { gravity = Gravity.CENTER }
    private val steps = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    private val action = AlookUi.button(activity, palette, "", style = "primary") { act() }
    private val stop = AlookUi.button(activity, palette, activity.tr("停止控制", "Stop control"), style = "secondary") {
        activity.startService(Intent(activity, PhoneControlService::class.java).setAction(PhoneControlService.STOP))
    }
    private val buttons = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        addView(stop, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        addView(action, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.5f).apply { marginStart = activity.dp(10) })
    }
    private val frame = FrameLayout(activity).apply {
        background = AlookUi.rounded(palette.secondary, activity.dpF(10f), palette.border, activity.dp(1).coerceAtLeast(1))
        setPadding(activity.dp(8), activity.dp(8), activity.dp(8), activity.dp(8))
        addView(picture, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        addView(message, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
    }
    val view: LinearLayout = AlookUi.card(activity, palette, paddingDp = 12).apply {
        addView(frame, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, activity.dp(EMPTY_HEIGHT_DP)))
        addView(steps, spaced())
        addView(buttons, spaced())
    }
    private var scope: CoroutineScope? = null

    init {
        render(PhoneControlService.state.value, PhoneSteps.current.value, PhoneConfirmation.pending.value)
        view.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(attached: View) { scope = MainScope().also(::follow) }
            override fun onViewDetachedFromWindow(detached: View) { scope?.cancel(); scope = null }
        })
    }

    private fun spaced() = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        .apply { topMargin = activity.dp(12) }

    private fun follow(scope: CoroutineScope) {
        scope.launch { combine(PhoneControlService.state, PhoneSteps.current, PhoneConfirmation.pending, ::Triple).collect { (state, steps, review) -> render(state, steps, review) } }
        scope.launch {
            while (isActive) {
                // A page in the background keeps its views, but no one is looking.
                if (view.windowVisibility == View.VISIBLE) refresh()
                delay(FRAME_MS)
            }
        }
    }

    private suspend fun refresh() {
        if (PhoneControlService.current?.display?.previewAvailable != true) return show(null)
        val image = ownerFrame(1280)
        // Between two pages there may be no picture. The last one stays until the next.
        if (image != null) show(image)
    }

    internal fun show(image: Bitmap?) {
        val visible = if (image == null) View.GONE else View.VISIBLE
        picture.setImageBitmap(image)
        if (picture.visibility == visible) return
        picture.visibility = visible
        message.visibility = if (image == null) View.VISIBLE else View.GONE
        frame.layoutParams = frame.layoutParams.apply {
            height = if (image == null) activity.dp(EMPTY_HEIGHT_DP) else activity.resources.displayMetrics.heightPixels * 55 / 100
        }
    }

    internal fun render(state: PhoneDisplayState, all: List<PhoneStep>, review: PhoneConfirmation?) {
        message.text = when (state) {
            PhoneDisplayState.Off -> activity.tr("手机控制没有开启。", "Phone control is off.")
            PhoneDisplayState.Main -> activity.tr("Bot 正在使用主屏。在「手机权限」中打开虚拟屏后，可以在这里查看。",
                "Bots use the main screen. Turn on the virtual display in Phone permissions to watch it here.")
            else -> displayMessage(state)?.let(activity::getString).orEmpty()
        }
        steps.removeAllViews()
        for (step in all.takeLast(SHOWN)) steps.addView(AlookUi.bodyText(activity, palette, step.line(activity), muted = !step.open))
        steps.visibility = if (all.isEmpty()) View.GONE else View.VISIBLE
        val next = PhoneNext.of(state, review != null)
        action.text = next?.label(activity)
        action.visibility = if (next == null) View.GONE else View.VISIBLE
        // Without control there is nothing to stop and nothing to take over.
        buttons.visibility = if (state == PhoneDisplayState.Off) View.GONE else View.VISIBLE
    }

    private fun act() {
        PhoneNext.of(PhoneControlService.state.value, PhoneConfirmation.pending.value != null)?.run(activity)
    }

    private companion object {
        const val FRAME_MS = 500L
        const val EMPTY_HEIGHT_DP = 140
        const val SHOWN = 6
    }
}
