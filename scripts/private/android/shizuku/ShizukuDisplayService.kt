package ai.alook.android

import android.annotation.SuppressLint
import android.content.ComponentName
import android.content.Context
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.os.Binder
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Process
import android.os.SystemClock
import android.util.Log
import android.view.Display
import androidx.annotation.Keep
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import kotlin.system.exitProcess
@Keep
class ShizukuDisplayService(private val app: Context) : IShizukuDisplay.Stub() {
    private val ownerUid = app.applicationInfo.uid
    private val platform by lazy { ShizukuPlatform(app) }
    private val audio by lazy { ShizukuAudio(platform.context, ownerUid) }
    private val frameThread = HandlerThread("alook-display-frames").apply { start() }
    private var screen: Screen? = null

    @Synchronized
    @SuppressLint("WrongConstant")
    override fun createDisplay(owner: IBinder, width: Int, height: Int, dpi: Int): Int = fromOwner("virtual_display_create_failed") {
        demand(screen == null, "virtual_display_busy")
        audio.restoreAll()
        val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 3)
        var display: VirtualDisplay? = null
        try {
            val displays = platform.context.getSystemService(DisplayManager::class.java)
            display = checkNotNull(displays.createVirtualDisplay("Alook Phone Control", width, height, dpi, reader.surface, CREATE_FLAGS))
            demand(display.display.displayId > Display.DEFAULT_DISPLAY &&
                display.display.flags and ISOLATED_DISPLAY_FLAGS == ISOLATED_DISPLAY_FLAGS, "virtual_display_unsupported")
            platform.hideIme(display.display.displayId)
            val current = Screen(display, reader, owner)
            owner.linkToDeath(current, 0)
            screen = current
            reader.setOnImageAvailableListener({ current.receiveFrame(it) }, Handler(frameThread.looper))
            current.id
        } catch (error: Exception) {
            val failed = screen
            screen = null
            if (failed != null) failed.close() else {
                display?.release()
                reader.close()
            }
            throw error
        }
    }

    @Synchronized
    override fun releaseDisplay(displayId: Int) = fromOwner("virtual_display_audio_restore_failed") {
        if (screen?.id == displayId) close() else if (screen == null) audio.restoreAll()
    }

    @Synchronized
    override fun foreground(displayId: Int): Bundle? = fromOwner("virtual_display_target_changed") {
        val current = requireScreen()
        demand(displayId == current.id || displayId == Display.DEFAULT_DISPLAY, "virtual_display_lost")
        front(isolatedTasks(current), displayId)?.target?.bundle()
    }

    @Synchronized
    override fun launch(displayId: Int, component: ComponentName): Bundle = fromOwner("virtual_display_launch_failed") {
        val current = requireScreen(displayId)
        val rows = isolatedTasks(current)
        front(rows, displayId)?.target?.takeIf { it.packageName == component.packageName }?.let { return@fromOwner it.bundle() }
        val pkg = component.packageName
        current.discardFrame()
        platform.launch(component, displayId, newTask = !rows.any { it.target.displayId == displayId && it.includes(pkg) })
        val started = awaitFront(displayId) { it.packageName == pkg || it.confirmation }
        isolatedTasks(current)
        demand(started != null, "virtual_display_launch_failed")
        checkNotNull(started).bundle()
    }

    @Synchronized
    override fun move(taskId: Int, sourceDisplayId: Int, packageName: String, destinationDisplayId: Int): Bundle =
        fromOwner("virtual_display_move_failed") {
            val current = requireScreen()
            val handToUser = sourceDisplayId == current.id && destinationDisplayId == Display.DEFAULT_DISPLAY
            val handToAgent = destinationDisplayId == current.id && sourceDisplayId == Display.DEFAULT_DISPLAY
            demand(handToUser || handToAgent, "virtual_display_move_failed")
            val rows = isolatedTasks(current)
            val target = rows.firstOrNull {
                it.target.taskId == taskId && it.target.displayId == sourceDisplayId && it.target.packageName == packageName
            }?.target ?: throw ShizukuDisplayFailure("virtual_display_target_changed")
            val destination = target.copy(displayId = destinationDisplayId)
            try {
                current.discardFrame()
                platform.move(taskId, destinationDisplayId)
                val moved = awaitFront(destinationDisplayId) { it == destination }
                demand(moved == destination, "virtual_display_move_failed")
                if (handToUser) audio.restore(packageName)
                isolatedTasks(current)
                destination.bundle()
            } catch (error: Exception) {
                val after = runCatching { platform.tasks() }.getOrNull()
                val observed = after?.firstOrNull { it.target == target || it.target == destination }?.target
                val original = if (error is ShizukuDisplayFailure) checkNotNull(error.message) else "virtual_display_move_failed"
                val restore = original != "virtual_display_audio_restore_failed" && after != null &&
                    (observed?.displayId == Display.DEFAULT_DISPLAY || after.none { it.target.displayId == current.id && it.includes(packageName) })
                val reason = if (restore) {
                    try {
                        audio.restore(packageName)
                        original
                    } catch (failure: ShizukuDisplayFailure) {
                        checkNotNull(failure.message)
                    }
                } else original
                observed?.bundle()?.apply { putString("moveError", reason) } ?: throw ShizukuDisplayFailure(reason)
            }
        }

    @Synchronized
    override fun tap(displayId: Int, taskId: Int, packageName: String, x: Int, y: Int) =
        fromOwner("virtual_display_tap_failed") {
            val current = requireForeground(displayId, taskId, packageName)
            demand(current.contains(x, y), "stale_target")
            platform.tap(displayId, platform.appUid(packageName), x, y)
        }

    @Synchronized
    override fun back(displayId: Int, taskId: Int, packageName: String) = fromOwner("virtual_display_back_failed") {
        requireForeground(displayId, taskId, packageName)
        platform.back(displayId, platform.appUid(packageName))
    }

    @Synchronized
    override fun capture(displayId: Int, taskId: Int, packageName: String, maxWidth: Int): ByteArray? =
        fromOwner("screenshot_unavailable") {
            val current = requireForeground(displayId, taskId, packageName)
            val frame = current.capture(maxWidth.coerceIn(1, 960))
            requireForeground(displayId, taskId, packageName)
            frame
        }

    @Synchronized
    override fun destroy() {
        if (Binder.getCallingUid() != Process.myUid()) return
        runCatching { close() }.onFailure { Log.w(TAG, "Could not restore isolated audio", it) }
        frameThread.quitSafely()
        exitProcess(0)
    }

    private fun isolatedTasks(current: Screen): List<ShizukuPlatform.Task> {
        demand(current.display.display.isValid, "virtual_display_lost")
        demand(current.display.display.state == Display.STATE_ON, "virtual_display_sleeping")
        val rows = platform.tasks()
        val top = front(rows, current.id)?.target
        if (top != current.target) {
            current.discardFrame()
            current.target = top
        }
        val outside = rows.filter { it.visible && it.target.displayId != current.id }
        for (pkg in outside.flatMap { it.packages }.distinct()) if (audio.holds(pkg)) audio.restore(pkg)
        if (top != null && !top.confirmation && outside.none { it.includes(top.packageName) } &&
            !audio.holds(top.packageName) && current.audioAttempt != top) {
            current.audioAttempt = top
            try {
                platform.requireAudioPrivileges()
                val uid = platform.isolatableAppUid(top.packageName)
                if (uid != ownerUid && !platform.isPlaying(uid)) audio.isolate(top.packageName, uid)
            } catch (e: ShizukuDisplayFailure) {
                if (e.message == "virtual_display_audio_restore_failed") throw e
                Log.i(TAG, "Audio isolation skipped: ${e.message}")
            }
        }
        return rows
    }

    private fun front(rows: List<ShizukuPlatform.Task>, displayId: Int) =
        rows.firstOrNull { it.target.displayId == displayId && it.visible }

    private fun awaitFront(displayId: Int, matches: (ShizukuTask) -> Boolean): ShizukuTask? {
        val deadline = SystemClock.elapsedRealtime() + 2_500
        do {
            val rows = platform.tasks()
            val top = front(rows, displayId)?.target
            if (top != null && matches(top)) return top
            SystemClock.sleep(75)
        } while (SystemClock.elapsedRealtime() < deadline)
        return null
    }

    private fun requireScreen(displayId: Int? = null): Screen =
        screen?.takeIf { displayId == null || it.id == displayId } ?: throw ShizukuDisplayFailure("virtual_display_lost")

    private fun requireForeground(displayId: Int, taskId: Int, packageName: String): Screen = requireScreen(displayId).also {
        demand(front(isolatedTasks(it), displayId)?.target == ShizukuTask(taskId, displayId, packageName), "virtual_display_target_changed")
    }

    private fun close() {
        val current = screen
        screen = null
        try {
            current?.close()
        } finally {
            audio.restoreAll()
        }
    }

    private inline fun <T> fromOwner(reason: String, action: () -> T): T = shellCall(ownerUid, TAG, reason, action)

    private inner class Screen(val display: VirtualDisplay, private val reader: ImageReader, val owner: IBinder) : IBinder.DeathRecipient {
        val id = display.display.displayId
        var target: ShizukuTask? = null
        var audioAttempt: ShizukuTask? = null
        private var latest: Image? = null

        fun contains(x: Int, y: Int) = x in 0 until reader.width && y in 0 until reader.height

        @Synchronized
        fun receiveFrame(source: ImageReader) {
            val image = runCatching { source.acquireLatestImage() }.getOrNull() ?: return
            latest?.close()
            latest = image
        }

        @Synchronized
        fun discardFrame() {
            latest?.close()
            latest = null
            reader.acquireLatestImage()?.close()
        }

        @Synchronized
        fun capture(maxEdge: Int): ByteArray? {
            val image = latest ?: return null
            val plane = image.planes.single()
            val source = plane.buffer.duplicate()
            val rowBytes = image.width * plane.pixelStride
            val packed = if (plane.rowStride == rowBytes) source else ByteBuffer.allocate(rowBytes * image.height).apply {
                for (y in 0 until image.height) {
                    val offset = y * plane.rowStride
                    source.limit(offset + rowBytes).position(offset)
                    put(source)
                }
                flip()
            }
            val bounds = Bitmap.createBitmap(image.width, image.height, Bitmap.Config.ARGB_8888)
            try {
                bounds.copyPixelsFromBuffer(packed)
                val ratio = minOf(1.0, maxEdge.toDouble() / maxOf(image.width, image.height))
                val scaled = Bitmap.createScaledBitmap(bounds, (image.width * ratio).toInt().coerceAtLeast(1),
                    (image.height * ratio).toInt().coerceAtLeast(1), true)
                try {
                    val output = ByteArrayOutputStream()
                    if (!scaled.compress(Bitmap.CompressFormat.JPEG, 75, output) || output.size() >= 512 * 1024) return null
                    return output.toByteArray()
                } finally {
                    if (scaled !== bounds) scaled.recycle()
                }
            } finally {
                bounds.recycle()
            }
        }

        @Synchronized
        fun close() {
            runCatching { owner.unlinkToDeath(this, 0) }
            reader.setOnImageAvailableListener(null, null)
            try {
                display.release()
            } finally {
                latest?.close()
                latest = null
                reader.close()
            }
        }

        override fun binderDied() = synchronized(this@ShizukuDisplayService) {
            if (screen === this) runCatching { this@ShizukuDisplayService.close() }
                .onFailure { Log.w(TAG, "Could not restore isolated audio", it) }
        }
    }

    private companion object {
        const val TAG = "AlookVirtualDisplay"
        const val SUPPORTS_TOUCH = 1 shl 6
        const val DESTROY_CONTENT_ON_REMOVAL = 1 shl 8
        const val TRUSTED = 1 shl 10
        const val TOUCH_FEEDBACK_DISABLED = 1 shl 13
        const val OWN_FOCUS = 1 shl 14
        const val STEAL_TOP_FOCUS_DISABLED = 1 shl 16
        const val CREATE_FLAGS = DisplayManager.VIRTUAL_DISPLAY_FLAG_PUBLIC or DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY or
            SUPPORTS_TOUCH or DESTROY_CONTENT_ON_REMOVAL or TRUSTED or TOUCH_FEEDBACK_DISABLED or OWN_FOCUS or STEAL_TOP_FOCUS_DISABLED
        const val ISOLATED_DISPLAY_FLAGS = (1 shl 7) or (1 shl 10) or (1 shl 11) or (1 shl 12)
    }
}

internal class ShizukuDisplayFailure(reason: String) : IllegalStateException(reason)

/** Runs what this app asks for with the rights of the shell, and tells it only the reason of a failure. */
internal inline fun <T> shellCall(ownerUid: Int, tag: String, reason: String, action: () -> T): T {
    check(Binder.getCallingUid() == ownerUid) { "shizuku_permission_denied" }
    val identity = Binder.clearCallingIdentity()
    try {
        return action()
    } catch (error: ShizukuDisplayFailure) {
        throw error
    } catch (error: Exception) {
        Log.w(tag, "$reason (${error.cause?.javaClass?.simpleName ?: error.javaClass.simpleName})")
        throw IllegalStateException(reason)
    } finally {
        Binder.restoreCallingIdentity(identity)
    }
}

internal fun demand(condition: Boolean, reason: String) {
    if (!condition) throw ShizukuDisplayFailure(reason)
}
