package ai.alook.android

import android.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.cancel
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
    fun allows(userId: String, machineId: String, state: PhoneDisplayState, session: Any?): Boolean =
        connection != null && connection === session &&
        owner.isNotEmpty() && owner == userId && machine == machineId &&
            state is PhoneDisplayState.Virtual && state.hasTask && !state.confirmation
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
        fun allowed() = AndroidMachine.online() && display.previewAvailable &&
            grant.allows(message.optString("ownerUserId"), message.optString("machineId"), display.state, AndroidMachine.previewConnection)
        fun unavailable() = reply(JSONObject().put("available", false))
        if (!allowed()) return unavailable()
        if (action == "status") return reply(JSONObject().put("available", true))
        if (action != "frame" || pending?.isActive == true) return unavailable()
        pending = scope.launch {
            try {
                val image = display.withScreen(unattended = true, reading = true) {
                    check(allowed())
                    display.capture()
                }
                if (!allowed()) return@launch unavailable()
                reply(JSONObject().put("available", true).put("jpeg", Base64.encodeToString(image, Base64.NO_WRAP)))
            } catch (e: CancellationException) {
                unavailable()
                throw e
            } catch (_: Exception) { unavailable() }
        }
    }
}
