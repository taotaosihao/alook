package ai.alook.android

import android.app.KeyguardManager
import android.content.ComponentName
import android.content.Context
import android.os.PowerManager
import android.view.Display
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

internal fun requiresPhoneOwner(pkg: String, activity: String): Boolean =
    pkg in setOf("com.android.settings", "com.eg.android.AlipayGphone") ||
    Regex("pay|wallet|permission|grant", RegexOption.IGNORE_CASE).containsMatchIn(activity) || when (pkg) {
    "com.miui.securitycenter" -> activity.endsWith(".ConfirmStartActivity") || activity.contains(".permcenter.")
    "com.android.permissioncontroller", "com.google.android.permissioncontroller",
    "com.android.packageinstaller", "com.google.android.packageinstaller", "com.miui.packageinstaller" -> true
    else -> false
}

internal sealed interface PhoneDisplayState {
    data object Off : PhoneDisplayState
    data object Main : PhoneDisplayState
    data object Starting : PhoneDisplayState
    data class Virtual(
        val hasTask: Boolean = false,
        val readRequired: Boolean = false,
        val isolationVerified: Boolean = false,
        val confirmation: Boolean = false,
    ) : PhoneDisplayState

    enum class Move { TO_MAIN, TO_VIRTUAL }
    data class Manual(
        val onMain: Boolean,
        val move: Move? = null,
        val error: String? = null,
    ) : PhoneDisplayState

    data class Unavailable(val error: String) : PhoneDisplayState

    val handoff: Move?
        get() = when (this) {
            is Virtual -> if (hasTask) Move.TO_MAIN else null
            is Manual -> if (move != null || error == "virtual_display_lost" ||
                error == "virtual_display_audio_restore_failed") null
            else if (onMain) Move.TO_VIRTUAL else Move.TO_MAIN
            else -> null
        }

    val screen: String
        get() = when (this) {
            Main -> "main"
            is Virtual -> "virtual"
            is Manual -> "manual"
            else -> "unavailable"
        }

    val connectionProblem: String?
        get() = when (this) {
            Starting -> "display_recovering"
            is Unavailable -> "display_unavailable"
            is Virtual -> if (confirmation) "confirmation_required" else null
            is Manual -> if (error == "virtual_display_lost") "display_unavailable" else null
            else -> null
        }

    val refusal: String?
        get() = when (this) {
            Off -> "offline"
            Starting -> "virtual_display_starting"
            is Virtual -> if (confirmation) "virtual_confirmation_required" else null
            is Manual -> "manual_control"
            is Unavailable -> error
            else -> null
        }

    fun uiRefusal(unattended: Boolean, reading: Boolean): String? {
        refusal?.let { return it }
        if (unattended && this !is Virtual) return "unattended_ui_unavailable"
        if (this is Virtual && readRequired && !reading) return "screen_read_required"
        return null
    }
}
internal class PhoneDisplaySession(
    private val context: Context,
    virtual: Boolean,
    private val stateChanged: (PhoneDisplayState) -> Unit,
    private val interruptCall: (String) -> Unit,
) {
    private val scope = MainScope()
    private val keyguard = context.getSystemService(KeyguardManager::class.java)
    private val power = context.getSystemService(PowerManager::class.java)
    private var displayId: Int? = null
    private var task: ShizukuTask? = null
    private var creation: Job? = null
    private var verified = false
    private var recovery = false
    var lastFailure: String? = null
        private set
    var state: PhoneDisplayState = if (virtual) PhoneDisplayState.Starting else PhoneDisplayState.Main
        private set

    val locked: Boolean get() = keyguard.isKeyguardLocked

    val previewAvailable: Boolean
        get() = (state as? PhoneDisplayState.Virtual)?.hasTask == true && live() && !keyguard.isKeyguardLocked

    val canRunUnattended: Boolean
        get() = state is PhoneDisplayState.Virtual && live() && !keyguard.isKeyguardLocked

    private fun live() = displayId?.let(ShizukuDisplay::isAlive) == true

    private fun show(next: PhoneDisplayState) {
        state = next
        stateChanged(next)
    }

    fun start() {
        stateChanged(state)
        if (state != PhoneDisplayState.Starting) return
        scope.launch {
            while (isActive) {
                delay(900)
                val id = displayId ?: continue
                if (state !is PhoneDisplayState.Virtual || screenOperations.isLocked ||
                    !power.isInteractive || keyguard.isKeyguardLocked) continue
                screenOperations.withLock {
                    if (state !is PhoneDisplayState.Virtual || displayId != id) return@withLock
                    try {
                        refresh(id)
                    } catch (e: IllegalStateException) {
                        if (e is CancellationException) throw e
                        if (!live()) fail("virtual_display_lost")
                        else lastFailure = e.message
                    }
                }
            }
        }
        create()
    }

    private fun create() {
        if (state != PhoneDisplayState.Starting) return
        creation = scope.launch {
            screenOperations.withLock {
                if (state != PhoneDisplayState.Starting) return@withLock
                try {
                    displayId = ShizukuDisplay.create(context) { lost ->
                        if (lost == displayId) fail("virtual_display_lost")
                    }
                    if (state == PhoneDisplayState.Starting) {
                        if (live()) {
                            recovery = false
                            show(PhoneDisplayState.Virtual())
                        } else fail("virtual_display_lost")
                    }
                } catch (e: IllegalStateException) {
                    if (e is CancellationException) throw e
                    if (state == PhoneDisplayState.Starting) {
                        fail(e.message ?: "virtual_display_create_failed")
                    }
                }
            }
        }
    }

    fun setIsolationVerified(enabled: Boolean) {
        val current = state as? PhoneDisplayState.Virtual ?: return
        if (!current.hasTask || !live() || keyguard.isKeyguardLocked) return
        verified = enabled
        show(current.copy(isolationVerified = enabled))
    }

    private fun fail(reason: String) {
        if (state == PhoneDisplayState.Off || state is PhoneDisplayState.Unavailable) return
        verified = false
        lastFailure = reason
        val manual = state as? PhoneDisplayState.Manual
        show(if (manual == null) PhoneDisplayState.Unavailable(reason) else manual.copy(move = null, error = reason))
        interruptCall(reason)
        scope.launch {
            screenOperations.withLock { release() }
            if (manual != null || reason != "virtual_display_lost" || recovery ||
                (state as? PhoneDisplayState.Unavailable)?.error != reason) return@launch
            recovery = true
            show(PhoneDisplayState.Starting)
            delay(500)
            while (state == PhoneDisplayState.Starting && !power.isInteractive) delay(1000)
            create()
        }
    }

    fun close() {
        if (state == PhoneDisplayState.Off) return
        show(PhoneDisplayState.Off)
        creation?.cancel()
        scope.launch {
            screenOperations.withLock { release() }
            scope.cancel()
        }
    }

    private suspend fun release() {
        val id = displayId ?: return
        displayId = null
        task = null
        try {
            ShizukuDisplay.release(id)
        } catch (e: IllegalStateException) {
            if (e is CancellationException) throw e
            val reason = e.message ?: "virtual_display_lost"
            when (val current = state) {
                is PhoneDisplayState.Manual -> show(current.copy(move = null, error = reason))
                is PhoneDisplayState.Unavailable -> show(PhoneDisplayState.Unavailable(reason))
                PhoneDisplayState.Off -> stateChanged(PhoneDisplayState.Unavailable(reason))
                else -> Unit
            }
        }
    }

    fun takeOver() {
        if (state.handoff == PhoneDisplayState.Move.TO_MAIN) {
            move(PhoneDisplayState.Manual(onMain = false, move = PhoneDisplayState.Move.TO_MAIN))
        }
    }

    fun giveBack() {
        if (state.handoff == PhoneDisplayState.Move.TO_VIRTUAL) {
            move(PhoneDisplayState.Manual(onMain = true, move = PhoneDisplayState.Move.TO_VIRTUAL))
        }
    }

    private fun move(pending: PhoneDisplayState.Manual) {
        if (keyguard.isKeyguardLocked) return
        show(pending)
        interruptCall("manual_control")
        scope.launch {
            screenOperations.withLock {
                if (state !== pending) return@withLock
                try {
                    if (!live()) {
                        fail("virtual_display_lost")
                        return@withLock
                    }
                    check(!keyguard.isKeyguardLocked) { "locked" }
                    val source = checkNotNull(task) { "virtual_display_target_changed" }
                    val id = checkNotNull(displayId)
                    task = try {
                        ShizukuDisplay.move(source, if (pending.onMain) id else Display.DEFAULT_DISPLAY)
                    } catch (e: IllegalStateException) {
                        if (!pending.onMain || !source.confirmation || e.message != "virtual_display_target_changed") throw e
                        ShizukuDisplay.foreground(id)
                    }
                    if (state !== pending) return@withLock
                    show(if (pending.onMain) PhoneDisplayState.Virtual(
                        hasTask = task != null, readRequired = task != null, isolationVerified = verified,
                        confirmation = task?.confirmation == true,
                    ) else PhoneDisplayState.Manual(onMain = true))
                } catch (e: IllegalStateException) {
                    if (e is CancellationException) throw e
                    if (state === pending) {
                        val observed = (e as? ShizukuMoveFailure)?.observed
                        if (observed != null) task = observed
                        show(pending.copy(
                            onMain = observed?.let { it.displayId == Display.DEFAULT_DISPLAY } ?: pending.onMain,
                            move = null, error = e.message ?: "virtual_display_move_failed",
                        ))
                    }
                }
            }
        }
    }

    suspend fun <T> withScreen(unattended: Boolean, reading: Boolean, block: suspend (Int) -> T): T =
        screenOperations.withLock {
            if (state is PhoneDisplayState.Virtual) {
                check(power.isInteractive && !keyguard.isKeyguardLocked) { "locked" }
                refresh(checkNotNull(displayId))
            }
            state.uiRefusal(unattended, reading)?.let { error(it) }
            val id = if (state == PhoneDisplayState.Main) Display.DEFAULT_DISPLAY else virtualId()
            block(id)
        }

    private fun virtualId(): Int {
        state.refusal?.let { error(it) }
        check(state is PhoneDisplayState.Virtual) { "virtual_display_required" }
        if (!live()) {
            fail("virtual_display_lost")
            error("virtual_display_lost")
        }
        return checkNotNull(displayId)
    }

    fun requireCurrent(id: Int, unattended: Boolean) {
        if (id == Display.DEFAULT_DISPLAY) {
            check(state == PhoneDisplayState.Main && !unattended) { "unattended_ui_unavailable" }
        } else {
            check(virtualId() == id) { "virtual_display_lost" }
            if (unattended) check(canRunUnattended) { "unattended_ui_unavailable" }
        }
    }

    fun packageOn(id: Int) = task?.takeIf { it.displayId == id }?.packageName

    private suspend fun refresh(id: Int) {
        val current = ShizukuDisplay.foreground(id)
        val previous = state as? PhoneDisplayState.Virtual ?: return
        if (id != displayId || current == task) return
        task = current
        verified = false
        show(previous.copy(hasTask = current != null, confirmation = current?.confirmation == true,
            readRequired = current != null, isolationVerified = false))
    }

    suspend fun verifyTask(id: Int) {
        refresh(id)
        check(virtualId() == id) { "virtual_display_lost" }
        checkNotNull(task) { "virtual_app_required" }
    }

    suspend fun launch(id: Int, component: ComponentName) {
        withContext(NonCancellable) {
            task = ShizukuDisplay.launch(id, component)
            val current = state as? PhoneDisplayState.Virtual ?: return@withContext
            verified = false
            show(current.copy(hasTask = true, isolationVerified = false, confirmation = task?.confirmation == true))
        }
    }

    suspend fun tap(id: Int, x: Int, y: Int) {
        check(virtualId() == id) { "virtual_display_lost" }
        val expected = checkNotNull(task?.takeIf { it.displayId == id }) { "virtual_display_target_changed" }
        withContext(NonCancellable) { ShizukuDisplay.tap(expected, x, y) }
    }

    suspend fun back(id: Int) = withContext(NonCancellable) { ShizukuDisplay.back(id) }

    fun readCompleted() {
        val current = state as? PhoneDisplayState.Virtual ?: return
        if (current.readRequired) show(current.copy(readRequired = false))
    }

    /** Does not wait for a running tool, so the picture keeps moving while a step waits for the owner. */
    suspend fun capture(forOwner: Boolean = false, maxEdge: Int = 720): ByteArray {
        val id = if (forOwner) checkNotNull(displayId) { "virtual_display_lost" } else virtualId()
        check(!locked) { "locked" }
        val expected = checkNotNull(task) { "virtual_app_required" }
        val image = ShizukuDisplay.capture(id, forOwner, maxEdge)
        check(displayId == id && task === expected && previewAvailable && (forOwner || state.refusal == null)) { "virtual_preview_unavailable" }
        return image
    }

    companion object {
        private val screenOperations = Mutex()
    }
}
