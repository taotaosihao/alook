package ai.alook.android

import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Build
import android.view.Display
import android.view.accessibility.AccessibilityWindowInfo
import androidx.core.graphics.scale
import java.io.ByteArrayOutputStream
import kotlin.math.abs
import kotlinx.coroutines.CancellationException

private const val EDGE = 1024
/** The server takes no larger ones. */
private const val MAX_BYTES = 140_000
private const val GREY_EDGE = 16

/** One look at a call. `grey` is a tiny copy that tells whether anything has changed. */
internal class CallView(val jpeg: ByteArray, val grey: ByteArray)

/** The window of the app a call runs in, also when it is small in a corner. Nothing else on the screen is in it. Null when it cannot be seen. */
internal suspend fun callView(app: String): CallView? {
    val service = LocalControl.connected ?: return null
    if (Build.VERSION.SDK_INT < 34) return null
    fun size(window: AccessibilityWindowInfo) = Rect().also(window::getBoundsInScreen).run { width() * height() }
    return try {
        val window = service.windowsOnAllDisplays[Display.DEFAULT_DISPLAY].orEmpty()
            .filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION && it.root?.packageName?.toString() == app }.maxByOrNull(::size) ?: return null
        withWindow(service, window.id, ::callView)
    } catch (error: RuntimeException) {
        if (error is CancellationException) throw error
        null
    }
}

private fun callView(image: Bitmap): CallView? {
    // The system hands out an image that only the graphics chip can read.
    val copy = image.copy(Bitmap.Config.ARGB_8888, false) ?: return null
    val (width, height) = scaledWindow(copy.width, copy.height, EDGE)
    val small = copy.scale(width, height)
    val tiny = small.scale(GREY_EDGE, GREY_EDGE)
    try {
        val pixels = IntArray(GREY_EDGE * GREY_EDGE).also { tiny.getPixels(it, 0, GREY_EDGE, 0, 0, GREY_EDGE, GREY_EDGE) }
        val grey = ByteArray(pixels.size) { at -> pixels[at].let { ((it shr 16 and 0xff) + (it shr 8 and 0xff) + (it and 0xff)) / 3 }.toByte() }
        if (isBlank(grey)) return null
        for (quality in listOf(72, 50, 30)) {
            val bytes = ByteArrayOutputStream().also { small.compress(Bitmap.CompressFormat.JPEG, quality, it) }.toByteArray()
            if (bytes.size in 1..MAX_BYTES) return CallView(bytes, grey)
        }
        return null
    } finally {
        for (one in setOf(tiny, small, copy)) one.recycle()
    }
}

private fun shade(value: Byte) = value.toInt() and 0xff

/** An app that hides its picture leaves one even colour. */
internal fun isBlank(grey: ByteArray) = grey.maxOf(::shade) - grey.minOf(::shade) < 12

internal fun looksNew(before: ByteArray?, now: ByteArray) = before == null || now.indices.sumOf { abs(shade(now[it]) - shade(before[it])) } > now.size * 4
