package ai.alook.android

import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Context
import android.hardware.display.DisplayManager
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.PowerManager
import android.os.StatFs
import android.os.SystemClock
import android.provider.MediaStore
import android.provider.MediaStore.MediaColumns as Columns
import android.util.DisplayMetrics
import android.util.Log
import android.view.Display
import android.view.Surface
import java.nio.ByteBuffer
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What is recorded of a call. It stays on this phone. */
internal enum class CallTape(val code: String) {
    NONE("none"), SOUND("sound"), SCREEN("screen");

    companion object {
        fun of(code: String) = entries.firstOrNull { it.code == code } ?: throw IllegalArgumentException("invalid_arguments")
    }
}

/** The recording that is going on, or the last one. */
internal data class CallTapeState(
    val kind: CallTape,
    val startedAt: Long = SystemClock.elapsedRealtime(),
    val running: Boolean = true,
    val seconds: Long = 0,
    val file: Uri? = null,
    val problem: String? = null,
)

internal fun tapeTime(seconds: Long): String = if (seconds < 3_600) "%02d:%02d".format(seconds / 60, seconds % 60)
    else "%d:%02d:%02d".format(seconds / 3_600, seconds / 60 % 60, seconds % 60)

/** The name of the app and the time. Whom the owner talked to is not in it. */
internal fun tapeName(app: String, at: Date): String =
    app.replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), " ").trim().take(40).ifEmpty { "Alook" } + SimpleDateFormat(" yyyy-MM-dd HH-mm-ss", Locale.US).format(at)

/** The screen made smaller, in steps that every encoder takes. */
internal fun tapeSize(width: Int, height: Int, longest: Int = 1_600): Pair<Int, Int> {
    val scale = minOf(1f, longest.toFloat() / maxOf(width, height))
    fun step(edge: Int) = ((edge * scale).roundToInt() / 16 * 16).coerceAtLeast(16)
    return step(width) to step(height)
}

/** Places sound by the clock. Without this a gap would shorten it, and it would run ahead of the picture. */
internal class TapeClock(private val rate: Int = CALL_SOUND_RATE) {
    private var samples = 0L
    val us get() = samples * 1_000_000 / rate

    /** How much silence belongs in front of a piece of `count` samples that ended at `endUs`. Small delays are left alone. */
    fun missing(endUs: Long, count: Int): Int {
        val gap = endUs * rate / 1_000_000 - count - samples
        return if (gap > rate / 5) gap.toInt() else 0
    }

    fun add(count: Int) { samples += count }
}

/**
 * Records a call into one file on this phone: both sides, the AI, and the screen when the owner wants it. Nothing of it is sent anywhere.
 * The sound matters more, so a picture that fails only leaves the picture out.
 */
@SuppressLint("NewApi")
internal class CallRecorder(context: Context, private val app: String, wanted: CallTape, private val onState: (CallRecorder, CallTapeState) -> Unit) {
    private class Piece(val sound: ByteArray, val atUs: Long)
    private class Sample(val ofPicture: Boolean, val data: ByteBuffer, val info: MediaCodec.BufferInfo)

    private val context = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val pieces = ArrayBlockingQueue<Piece>(MAX_WAITING)
    private val said = ArrayBlockingQueue<ByteArray>(MAX_SAID)
    private val startedUs = System.nanoTime() / 1_000
    private val clock = TapeClock()
    private val info = MediaCodec.BufferInfo()
    /** What has given its last piece. Asked again, an encoder would only say that there is nothing yet. */
    private val over = mutableSetOf<MediaCodec>()
    private val awake = context.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "alook:tape")
    @Volatile private var open = true
    @Volatile private var finishedAt = 0L
    /** The screen could not be had. */
    @Volatile private var blind = false
    private var state = CallTapeState(wanted)
    private var sound: MediaCodec? = null
    private var picture: MediaCodec? = null
    private var soundFormat: MediaFormat? = null
    private var pictureFormat: MediaFormat? = null
    /** Set right when the encoder stamps its pictures with another clock. */
    private var pictureShiftUs: Long? = null
    private var lastPictureUs = -1L
    /** What was encoded before it was clear what the file holds. */
    private val early = mutableListOf<Sample>()
    private var file: TapeFile? = null

    fun start() {
        tell(state)
        Thread(::run, "call-tape").start()
    }

    /** Both sides of the call, as they come. */
    fun heard(other: ByteArray, owner: ByteArray) {
        if (!open) return
        val people = mixed(other, owner)
        pieces.offer(Piece(said.poll()?.let { mixed(people, it) } ?: people, System.nanoTime() / 1_000 - startedUs))
    }

    /** What the AI says into the call. */
    fun said(sound: ByteArray) { if (open) said.offer(sound) }

    fun finish() {
        if (open) finishedAt = SystemClock.elapsedRealtime()
        open = false
    }

    /** What is left is still written, unless the encoder hangs. */
    private fun overdue() = !open && SystemClock.elapsedRealtime() - finishedAt > LEFT_MS

    private fun tell(next: CallTapeState) {
        state = next
        main.post { onState(this, next) }
    }

    @SuppressLint("WakelockTimeout")
    private fun run() {
        var problem: String? = null
        awake.acquire()
        try {
            if (!hasRoom(ROOM_TO_START)) problem = "tape_no_space" else {
                sound = soundEncoder().apply { start() }
                if (state.kind == CallTape.SCREEN) openPicture()
                problem = record()
            }
        } catch (error: Exception) {
            Log.w(TAG, "recording failed", error)
            problem = "tape_failed"
        } finally {
            open = false
            blind = true
            for (one in listOfNotNull(sound, picture)) {
                runCatching { one.stop() }
                one.release()
            }
            val saved = runCatching { file?.close() }.onFailure { Log.w(TAG, "the file could not be closed", it) }.getOrNull()
            awake.release()
            tell(state.copy(running = false, seconds = clock.us / 1_000_000, file = saved, problem = problem ?: state.problem ?: if (saved == null) "tape_failed" else null))
        }
    }

    /** Until the end of the call. Says why it had to stop before. */
    private fun record(): String? {
        val encoder = checkNotNull(sound)
        var checkedAt = SystemClock.elapsedRealtime()
        var problem: String? = null
        while (open || (pieces.isNotEmpty() && !overdue())) {
            pieces.poll(CALL_FRAME_MS.toLong(), TimeUnit.MILLISECONDS)?.let { feed(encoder, it) }
            drain()
            val now = SystemClock.elapsedRealtime()
            if (now - checkedAt < CHECK_MS) continue
            checkedAt = now
            if (!hasRoom(ROOM_TO_GO_ON)) {
                problem = "tape_no_space"
                break
            }
        }
        val at = encoder.dequeueInputBuffer(END_MS * 1_000)
        if (at >= 0) encoder.queueInputBuffer(at, 0, 0, clock.us, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
        picture?.let { runCatching { it.signalEndOfInputStream() } }
        val until = SystemClock.elapsedRealtime() + END_MS
        var left = drain()
        while (left && SystemClock.elapsedRealtime() < until) {
            SystemClock.sleep(5)
            left = drain()
        }
        // A call that was over at once still gets its file.
        begin(force = true)
        return problem
    }

    private fun feed(encoder: MediaCodec, piece: Piece) {
        var silent = clock.missing(piece.atUs, piece.sound.size / 2)
        while (silent > 0) {
            val count = minOf(silent, SILENCE.size / 2)
            feed(encoder, SILENCE, count)
            silent -= count
        }
        feed(encoder, piece.sound, piece.sound.size / 2)
    }

    private fun feed(encoder: MediaCodec, sound: ByteArray, count: Int) {
        var from = 0
        while (from < count * 2) {
            val at = encoder.dequeueInputBuffer(10_000)
            if (at < 0) {
                if (overdue()) return
                drain()
                continue
            }
            val room = checkNotNull(encoder.getInputBuffer(at))
            val size = minOf(room.remaining(), count * 2 - from) and 1.inv()
            room.put(sound, from, size)
            encoder.queueInputBuffer(at, 0, size, clock.us, 0)
            clock.add(size / 2)
            from += size
        }
    }

    /** True as long as more is to come. */
    private fun drain(): Boolean {
        val soundLeft = drain(checkNotNull(sound), ofPicture = false)
        val pictureLeft = picture?.let { encoder ->
            try {
                drain(encoder, ofPicture = true)
            } catch (error: IllegalStateException) {
                Log.w(TAG, "the picture broke off", error)
                blind = true
                runCatching { encoder.release() }
                picture = null
                false
            }
        } == true
        begin(force = false)
        return soundLeft || pictureLeft
    }

    private fun drain(encoder: MediaCodec, ofPicture: Boolean): Boolean {
        while (encoder !in over) {
            val at = encoder.dequeueOutputBuffer(info, 0)
            if (at == MediaCodec.INFO_TRY_AGAIN_LATER) return true
            if (at == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                if (ofPicture) pictureFormat = encoder.outputFormat else soundFormat = encoder.outputFormat
            }
            if (at < 0) continue
            if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0 && info.size > 0) {
                if (ofPicture) info.presentationTimeUs = pictureAt(info.presentationTimeUs)
                keep(ofPicture, checkNotNull(encoder.getOutputBuffer(at)))
            }
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) over += encoder
            encoder.releaseOutputBuffer(at, false)
        }
        return false
    }

    private fun pictureAt(stampUs: Long): Long {
        val shift = pictureShiftUs ?: (System.nanoTime() / 1_000 - stampUs).let { if (it in 0..MAX_DELAY_US) 0L else it }.also { pictureShiftUs = it }
        // A file takes no picture that goes back in time.
        return maxOf(stampUs + shift - startedUs, lastPictureUs + 1).also { lastPictureUs = it }
    }

    private fun keep(ofPicture: Boolean, data: ByteBuffer) {
        data.position(info.offset).limit(info.offset + info.size)
        file?.let { return it.write(ofPicture, data, info) }
        val copy = ByteBuffer.allocateDirect(info.size).put(data).apply { flip() }
        early += Sample(ofPicture, copy, MediaCodec.BufferInfo().apply { set(0, info.size, info.presentationTimeUs, info.flags) })
    }

    /** The file has to know from the start whether it holds a picture. */
    private fun begin(force: Boolean) {
        if (file != null) return
        val ofSound = soundFormat ?: return
        val waits = state.kind == CallTape.SCREEN && pictureFormat == null
        if (waits && !blind && !force && clock.us < PICTURE_WAIT_US) return
        if (waits) {
            blind = true
            tell(state.copy(kind = CallTape.SOUND, problem = "tape_blind"))
        }
        val next = TapeFile(context, tapeName(app, Date(System.currentTimeMillis() - clock.us / 1_000)), ofSound, pictureFormat)
        file = next
        for (one in early) next.write(one.ofPicture, one.data, one.info)
        early.clear()
    }

    private fun soundEncoder() = encoder(MediaFormat.MIMETYPE_AUDIO_AAC, MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, CALL_SOUND_RATE, 1).apply {
        setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
        setInteger(MediaFormat.KEY_BIT_RATE, 48_000)
    })

    /** The system gives up an encoder that is slow to come, as on a busy phone. The next one is there soon. */
    private fun encoder(type: String, format: MediaFormat): MediaCodec {
        repeat(TRIES - 1) {
            try {
                return readyEncoder(type, format)
            } catch (error: IllegalStateException) {
                Log.w(TAG, "no encoder for $type yet", error)
            }
        }
        return readyEncoder(type, format)
    }

    private fun readyEncoder(type: String, format: MediaFormat): MediaCodec {
        val encoder = MediaCodec.createEncoderByType(type)
        try {
            encoder.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        } catch (error: Exception) {
            encoder.release()
            throw error
        }
        return encoder
    }

    /** The copy of the screen takes a moment to come. The sound does not wait for it. */
    private fun openPicture() {
        try {
            @Suppress("DEPRECATION")
            val screen = DisplayMetrics().also { context.getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(it) }
            val (width, height) = tapeSize(screen.widthPixels, screen.heightPixels)
            val encoder = encoder(MediaFormat.MIMETYPE_VIDEO_AVC, MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
                setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
                setInteger(MediaFormat.KEY_BIT_RATE, 2_000_000)
                setInteger(MediaFormat.KEY_FRAME_RATE, FRAMES)
                setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 5)
                setFloat(MediaFormat.KEY_MAX_FPS_TO_ENCODER, FRAMES.toFloat())
                // A screen that does not change sends nothing.
                setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 200_000)
            }).also { picture = it }
            val surface = encoder.createInputSurface()
            encoder.start()
            copyScreen(surface, width, height)
        } catch (error: Exception) {
            Log.w(TAG, "no picture", error)
            blind = true
            picture?.release()
            picture = null
        }
    }

    private fun copyScreen(surface: Surface, width: Int, height: Int) {
        CoroutineScope(Dispatchers.Main.immediate).launch {
            val shell = ShizukuCallAudio(context)
            try {
                shell.connect()
                if (open) shell.copyScreen(surface, width, height)
                while (open && !blind) delay(100)
            } catch (error: Exception) {
                Log.w(TAG, "no copy of the screen", error)
                blind = true
            } finally {
                withContext(Dispatchers.IO) { shell.close() }
                surface.release()
            }
        }
    }

    private fun hasRoom(bytes: Long) = runCatching { StatFs(Environment.getExternalStorageDirectory().path).availableBytes > bytes }.getOrDefault(true)

    private companion object {
        const val TAG = "AlookCallTape"
        const val FRAMES = 20
        const val TRIES = 3
        const val CHECK_MS = 5_000L
        const val END_MS = 2_000L
        const val LEFT_MS = 60_000L
        const val MAX_WAITING = 10_000 / CALL_FRAME_MS
        /** The AI's voice is written ahead by this much at most. */
        const val MAX_SAID = 1_000 / CALL_FRAME_MS
        const val PICTURE_WAIT_US = 20_000_000L
        const val MAX_DELAY_US = 1_000_000L
        const val ROOM_TO_START = 500_000_000L
        const val ROOM_TO_GO_ON = 200_000_000L
        val SILENCE = ByteArray(CALL_SOUND_RATE)
    }
}

/** Where the owner finds the recordings with any app for files or music. */
@SuppressLint("InlinedApi")
internal fun tapeFolder(ofPicture: Boolean) = (if (ofPicture) Environment.DIRECTORY_MOVIES else Environment.DIRECTORY_RECORDINGS) + "/Alook"

/** Shows up for other apps only when it is complete. */
@SuppressLint("NewApi")
private class TapeFile(context: Context, name: String, sound: MediaFormat, picture: MediaFormat?) {
    private val resolver = context.contentResolver
    private val uri: Uri
    private val target: ParcelFileDescriptor
    private val muxer: MediaMuxer
    private val soundTrack: Int
    private val pictureTrack: Int

    init {
        val table = if (picture != null) MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) else MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        uri = checkNotNull(resolver.insert(table, ContentValues().apply {
            put(Columns.RELATIVE_PATH, "${tapeFolder(picture != null)}/")
            put(Columns.DISPLAY_NAME, if (picture != null) "$name.mp4" else "$name.m4a")
            put(Columns.MIME_TYPE, if (picture != null) "video/mp4" else "audio/mp4")
            put(Columns.IS_PENDING, 1)
        }))
        try {
            target = checkNotNull(resolver.openFileDescriptor(uri, "rw"))
            muxer = MediaMuxer(target.fileDescriptor, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            soundTrack = muxer.addTrack(sound)
            pictureTrack = picture?.let(muxer::addTrack) ?: -1
            muxer.start()
        } catch (error: Exception) {
            runCatching { resolver.delete(uri, null, null) }
            throw error
        }
    }

    fun write(ofPicture: Boolean, data: ByteBuffer, info: MediaCodec.BufferInfo) {
        val track = if (ofPicture) pictureTrack else soundTrack
        if (track >= 0) muxer.writeSampleData(track, data, info)
    }

    fun close(): Uri = try {
        muxer.stop()
        muxer.release()
        target.close()
        check(resolver.update(uri, ContentValues().apply { put(Columns.IS_PENDING, 0) }, null, null) == 1)
        uri
    } catch (error: Exception) {
        runCatching { target.close() }
        runCatching { resolver.delete(uri, null, null) }
        throw error
    }
}
