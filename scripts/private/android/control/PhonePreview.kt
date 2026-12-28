package ai.alook.android

import android.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

internal class PreviewGrant {
    private var owner = ""
    private var machine = ""
    private var connection: Any? = null
    fun enable(userId: String, machineId: String, session: Any) {
        connection = session
        require(userId.isNotBlank() && machineId.isNotBlank())
        owner = userId
        machine = machineId
    }
    fun revoke() { connection = null; owner = ""; machine = "" }
    fun allows(userId: String, machineId: String, session: Any?): Boolean =
        connection != null && connection === session &&
        owner.isNotEmpty() && owner == userId && machine == machineId
}

/** Why there is no picture right now. Null when the virtual display can be shown. */
internal fun previewNotice(state: PhoneDisplayState, locked: Boolean): String? = when {
    state is PhoneDisplayState.Manual -> if (state.move != null) "moving" else if (state.handoff != null) "manual" else "lost"
    state == PhoneDisplayState.Starting -> "starting"
    state !is PhoneDisplayState.Virtual -> "lost"
    locked -> "locked"
    state.confirmation -> "owner_required"
    !state.hasTask -> "idle"
    else -> null
}

internal class PhonePreview {
    private val scope = MainScope()
    private val grant = PreviewGrant()
    private var pending: Job? = null
    var sharing = false
        private set

    fun setSharing(value: Boolean) {
        if (value) grant.enable(AndroidMachine.owner, AndroidMachine.machineId, AndroidMachine.previewConnection ?: return)
        else grant.revoke()
        sharing = value
        if (!value) pending?.cancel()
    }

    fun close() {
        setSharing(false)
        scope.cancel()
    }

    fun request(display: PhoneDisplaySession, message: JSONObject, reply: (JSONObject) -> Unit) {
        val action = message.optString("action")
        fun shared() = AndroidMachine.online() &&
            grant.allows(message.optString("ownerUserId"), message.optString("machineId"), AndroidMachine.previewConnection)
        fun answer(notice: String?, image: ByteArray? = null) {
            val visible = shared() && notice == null
            val result = JSONObject().put("available", visible)
            when (display.state.handoff) {
                PhoneDisplayState.Move.TO_MAIN -> result.put("handoff", "takeover")
                PhoneDisplayState.Move.TO_VIRTUAL -> result.put("handoff", "give_back")
                null -> Unit
            }
            if (shared()) result.put("steps", PhoneSteps.json(SHOWN_STEPS))
            if (notice != null && (shared() || action in handoffs)) result.put("notice", notice)
            if (visible && image != null) result.put("jpeg", Base64.encodeToString(image, Base64.NO_WRAP))
            reply(result)
        }
        fun notice() = previewNotice(display.state, display.locked)
        if (action in handoffs) {
            // The owner may stop a bot at any time, so this does not depend on sharing the picture.
            if (action == "takeover") display.takeOver() else display.giveBack()
            scope.launch {
                withTimeoutOrNull(MOVE_LIMIT_MS) {
                    while ((display.state as? PhoneDisplayState.Manual)?.move != null) delay(100)
                }
                answer(notice())
            }
            return
        }
        if (action != "frame" || !shared() || notice() != null) return answer(notice())
        if (pending?.isActive == true) return answer("waiting")
        pending = scope.launch {
            var image: ByteArray? = null
            try {
                image = display.capture()
            } catch (e: CancellationException) {
                answer("waiting")
                throw e
            } catch (_: Exception) {
                // The next request tries again.
            }
            answer(notice() ?: if (image == null) "waiting" else null, image)
        }
    }

    private companion object {
        val handoffs = setOf("takeover", "give_back")
        const val SHOWN_STEPS = 8
        const val MOVE_LIMIT_MS = 8_000L
    }
}
