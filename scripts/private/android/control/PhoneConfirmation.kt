package ai.alook.android

import android.app.Activity
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.UUID

internal const val PHONE_REVIEW_TIMEOUT_MS = 90_000L

internal fun formatReviewCountdown(remainingMs: Long, zh: Boolean = true): String {
    val seconds = ((remainingMs + 999L) / 1000L).coerceAtLeast(0L)
    return if (zh) {
        if (seconds > 0L) "剩余 ${seconds} 秒" else "已超时"
    } else {
        if (seconds > 0L) "${seconds}s left" else "Timed out"
    }
}

internal class PhoneConfirmation(val title: String, val details: String) {
    val id = UUID.randomUUID().toString()
    val expiresAtMs = System.currentTimeMillis() + PHONE_REVIEW_TIMEOUT_MS
    val answer = CompletableDeferred<Boolean>()

    fun intent(context: Context) = Intent(context, PhoneReviewActivity::class.java)
        .setAction(id).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    companion object {
        val pending = MutableStateFlow<PhoneConfirmation?>(null)
        const val CHANNEL = "phone_review"
        const val NOTICE = 4102
    }
}

internal suspend fun confirmPhoneAction(context: Context, title: String, details: String): Boolean =
    withContext(Dispatchers.Main.immediate) {
        val manager = context.getSystemService(NotificationManager::class.java)
        val lock = context.getSystemService(KeyguardManager::class.java)
        if (lock.isKeyguardLocked || !PhoneControlService.canNotify(context)) return@withContext false
        val request = PhoneConfirmation(title, details)
        if (!PhoneConfirmation.pending.compareAndSet(null, request)) return@withContext false
        val previousStatus = ScreenChats.status.value?.takeIf { it.phase == ScreenTaskPhase.Running }
        if (previousStatus != null) ScreenChats.status.value = previousStatus.copy(phase = ScreenTaskPhase.Approval)
        try {
            manager.createNotificationChannel(
                NotificationChannel(
                    PhoneConfirmation.CHANNEL,
                    context.getString(R.string.pc_review_request),
                    NotificationManager.IMPORTANCE_HIGH,
                ),
            )
            val open = PendingIntent.getActivity(
                context,
                0,
                request.intent(context),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_ONE_SHOT,
            )
            manager.notify(
                PhoneConfirmation.NOTICE,
                Notification.Builder(context, PhoneConfirmation.CHANNEL)
                    .setSmallIcon(R.drawable.ic_phone)
                    .setContentTitle(context.getString(R.string.pc_phone_control_title))
                    .setContentText(context.getString(R.string.pc_review_request))
                    .setContentIntent(open)
                    .setTimeoutAfter(PHONE_REVIEW_TIMEOUT_MS)
                    .build(),
            )
            val approved = withTimeoutOrNull(PHONE_REVIEW_TIMEOUT_MS) { request.answer.await() } == true
            approved && !lock.isKeyguardLocked && LocalControl.connected === context
        } finally {
            PhoneConfirmation.pending.value = null
            if (previousStatus != null && ScreenChats.status.value == previousStatus.copy(phase = ScreenTaskPhase.Approval)) {
                ScreenChats.status.value = previousStatus
            }
            manager.cancel(PhoneConfirmation.NOTICE)
        }
    }

class PhoneReviewActivity : Activity() {
    private val scope = MainScope()
    private var activeRequest: PhoneConfirmation? = null
    private var decided = false

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AlookLocale.wrap(newBase))
    }

    private fun decide(approve: Boolean) {
        if (decided) return
        decided = true
        val request = activeRequest
        if (request != null && PhoneConfirmation.pending.value === request) {
            request.answer.complete(approve)
        }
        finish()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val request = PhoneConfirmation.pending.value
        if (request == null || request.id != intent.action) return finish()
        activeRequest = request

        val palette = alookPalette()
        val isZh = AlookLocale.isChinese(this)
        AlookUi.applyWindowChrome(this, palette)

        val root = FrameLayout(this).apply {
            setBackgroundColor(palette.canvas)
            setPadding(dp(16), dp(16), dp(16), dp(16))
        }

        val card = AlookUi.card(this, palette, paddingDp = 20).apply {
            elevation = dpF(4f)
            layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER)
        }

        val topRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(12)
            }
        }
        val badge = AlookUi.pill(this, palette, tr("需要人工确认", "Confirmation Required"), AlookTone.WARNING)
        val timerPill = AlookUi.pill(this, palette, formatReviewCountdown(request.expiresAtMs - System.currentTimeMillis(), isZh), AlookTone.NEUTRAL, showDot = false)
        topRow.addView(badge)
        topRow.addView(View(this), LinearLayout.LayoutParams(0, 1, 1f))
        topRow.addView(timerPill)
        card.addView(topRow)

        card.addView(TextView(this).apply {
            text = request.title
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 19f)
            typeface = AlookUi.mediumTypeface
            letterSpacing = -0.015f
            setTextColor(palette.foreground)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(12)
            }
        })

        val detailScroll = ScrollView(this).apply {
            isVerticalScrollBarEnabled = false
            background = AlookUi.rounded(palette.secondary, dpF(10f), palette.border, dp(1).coerceAtLeast(1))
            setPadding(dp(14), dp(12), dp(14), dp(12))
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(16)
            }
        }
        detailScroll.addView(TextView(this).apply {
            text = request.details
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            typeface = AlookUi.regularTypeface
            setLineSpacing(0f, 1.4f)
            setTextColor(palette.foreground)
        })
        card.addView(detailScroll)

        card.addView(AlookUi.bodyText(this, palette, tr("超时未确认或锁屏将自动拒绝本次敏感操作。", "This sensitive action is automatically denied on timeout or screen lock.")).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = dp(16)
            }
        })

        val actions = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val cancelBtn = AlookUi.button(this, palette, getString(android.R.string.cancel), style = "secondary") {
            decide(false)
        }
        val confirmBtn = AlookUi.button(this, palette, getString(R.string.pc_confirm_action), style = "primary") {
            decide(true)
        }.apply {
            filterTouchesWhenObscured = true
        }
        actions.addView(cancelBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginEnd = dp(10)
        })
        actions.addView(confirmBtn, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.5f))
        card.addView(actions)
        root.addView(card)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            root.setOnApplyWindowInsetsListener { view, insets ->
                val edges = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                view.setPadding(dp(16) + edges.left, dp(16) + edges.top, dp(16) + edges.right, dp(16) + edges.bottom)
                insets
            }
            root.requestApplyInsets()
        }

        setContentView(root)

        scope.launch {
            PhoneConfirmation.pending.collect { if (it !== request) finish() }
        }
        scope.launch {
            while (isActive) {
                val left = request.expiresAtMs - System.currentTimeMillis()
                AlookUi.updatePill(
                    timerPill,
                    palette,
                    formatReviewCountdown(left, isZh),
                    if (left <= 15_000L) AlookTone.DANGER else AlookTone.NEUTRAL,
                )
                if (left <= 0L) break
                delay(1000L)
            }
        }
    }

    @Deprecated("System back bridge")
    override fun onBackPressed() {
        decide(false)
    }

    override fun onDestroy() {
        if (!decided && isFinishing) decide(false)
        scope.cancel()
        super.onDestroy()
    }
}
