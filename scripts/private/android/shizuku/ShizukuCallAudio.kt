package ai.alook.android

import android.content.ComponentName
import android.content.Context
import android.content.ServiceConnection
import android.os.Binder
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.view.Surface
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import rikka.shizuku.Shizuku

/** The sound of the call that is going on, through a service with the rights of the ADB shell. */
internal class ShizukuCallAudio(context: Context) {
    private companion object {
        /** Each call gets a service of its own, so that ending one never touches the next. */
        val count = AtomicInteger()
    }

    private val args = ShizukuDisplay.serviceArgs(context.applicationContext, ShizukuCallAudioService::class.java, "call", tag = "call-${count.incrementAndGet()}")
    private val ready = CompletableDeferred<IShizukuCallAudio>()
    /** The service lets go of the call when this process ends. */
    private val owner = Binder()
    @Volatile private var service: IShizukuCallAudio? = null

    private val binding = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, binder: IBinder) {
            ready.complete(IShizukuCallAudio.Stub.asInterface(binder))
        }

        override fun onServiceDisconnected(name: ComponentName) {
            ready.completeExceptionally(IllegalStateException("shizuku_unavailable"))
        }
    }

    /** Starts the service. The call is not touched yet. */
    suspend fun connect() {
        ShizukuDisplay.unavailableReason()?.let { error(it) }
        try {
            Shizuku.bindUserService(args, binding)
        } catch (error: RuntimeException) {
            throw IllegalStateException("shizuku_unavailable", error)
        }
        service = withTimeoutOrNull(15_000) { ready.await() } ?: error("shizuku_service_timeout")
    }

    /** Joins the call, or only listens to it. True when it runs in an app and not over the SIM card. */
    suspend fun open(simOnly: Boolean, listen: Boolean = false): Boolean = withContext(Dispatchers.IO) { checkNotNull(service).open(owner, simOnly, listen) }

    fun read(): ByteArray? = runCatching { service?.read() }.getOrNull()
    fun write(sound: ByteArray): Boolean = runCatching { service?.write(sound) }.getOrNull() == true
    fun problem(): String? = runCatching { service?.problem() }.getOrDefault("shizuku_unavailable")

    fun owner(toOther: Boolean, toAi: Boolean, hearsAi: Boolean) { runCatching { service?.owner(toOther, toAi, hearsAi) } }
    /** Whether the owner hears the other person only when this app plays them. */
    fun playsHere(): Boolean = runCatching { service?.playsHere() }.getOrNull() == true
    fun microphoneSilenced(): Boolean = runCatching { service?.microphoneSilenced() }.getOrNull() == true

    suspend fun copyScreen(surface: Surface, width: Int, height: Int) = withContext(Dispatchers.IO) { checkNotNull(service).copyScreen(owner, surface, width, height) }

    fun close() {
        runCatching { service?.close() }
        Handler(Looper.getMainLooper()).post { ShizukuDisplay.unbind(args, binding) }
    }
}
