package ai.alook.android

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal enum class ReplyDecision { CANCELLED, STALE, SUBMITTED }
internal suspend fun <T : Any> submitNotificationReply(
    original: T,
    confirm: suspend () -> Boolean,
    current: () -> T?,
    submit: (T) -> Unit,
): ReplyDecision {
    if (!confirm()) return ReplyDecision.CANCELLED
    currentCoroutineContext().ensureActive()
    val latest = current()
    if (latest == null || latest != original) return ReplyDecision.STALE
    submit(latest)
    return ReplyDecision.SUBMITTED
}
