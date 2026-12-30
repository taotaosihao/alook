package ai.alook.android

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import java.net.URI
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString.Companion.toByteString
import org.json.JSONObject

private const val MEETING_RECORDER = "alookMeetingRecorder"
private const val SOUND_RATE = 16_000
private const val FRAME_MS = 80
private const val FRAME_BYTES = SOUND_RATE / 1_000 * 2 * FRAME_MS
private const val SOUND_KEPT_MS = 5 * 60_000L
private const val LONGEST_WAIT_MS = 15_000L
private const val LONGEST_MEETING_MS = 6 * 60 * 60_000L + 5 * 60_000L

internal data class MeetingToRecord(val id: String, val address: String, val title: String)

internal sealed interface MeetingRecorderRequest {
    data class Start(val meeting: MeetingToRecord) : MeetingRecorderRequest
    data object Stop : MeetingRecorderRequest
    data object State : MeetingRecorderRequest
}

/** Sound may only go to the meeting service of the site this app belongs to. */
internal fun admitsMeetingAddress(address: String): Boolean {
    val uri = runCatching { URI(address) }.getOrNull() ?: return false
    return uri.scheme == "wss" && uri.rawAuthority == PHONE_TOOLS_ORIGIN.removePrefix("https://") && uri.rawPath == "/api/ws/meeting"
}

internal fun meetingRecorderRequest(type: String, id: String = "", address: String = "", title: String = ""): MeetingRecorderRequest? =
    when (type) {
        "start" -> if (id.isNotBlank() && id.length <= 64 && admitsMeetingAddress(address)) {
            MeetingRecorderRequest.Start(MeetingToRecord(id, address, title.take(100)))
        } else null
        "stop" -> MeetingRecorderRequest.Stop
        "state" -> MeetingRecorderRequest.State
        else -> null
    }

/** Sound that the server has not settled yet. Positions count from the start of the meeting. */
internal class MeetingSoundTail(private val frameMs: Int = FRAME_MS, private val keptMs: Long = SOUND_KEPT_MS) {
    class Rest(val lostUntil: Long?, val frames: List<ByteArray>)

    private val frames = ArrayDeque<ByteArray>()
    private var startMs = 0L
    private var placed = false

    fun add(frame: ByteArray) {
        frames.addLast(frame)
        if (frames.size.toLong() * frameMs > keptMs) drop(1)
    }

    /** Where to go on when the server is at [ms]. `lostUntil` is set when older sound is no longer there. */
    fun from(ms: Long): Rest {
        // The meeting may be older than this recorder.
        if (!placed) startMs = ms
        placed = true
        settle(ms)
        return Rest(startMs.takeIf { it > ms }, frames.toList())
    }

    fun settle(ms: Long) {
        if (placed) drop(((ms - startMs) / frameMs).coerceIn(0, frames.size.toLong()).toInt())
    }

    private fun drop(count: Int) {
        repeat(count) { frames.removeFirst() }
        startMs += count.toLong() * frameMs
    }
}

/** What the page shows. `phase` and `reason` are the ones of the web recorder. */
internal data class MeetingRecorderState(val meetingId: String, val phase: String, val reason: String? = null) {
    fun json(): String = JSONObject().put("meetingId", meetingId).put("phase", phase).put("reason", reason).toString()
}

/** Records one meeting. As a service it goes on with a locked screen, and without the page. */
class MeetingRecorderService : Service() {
    companion object {
        private const val CHANNEL = "meeting-recorder"
        private const val NOTIFICATION = 4105
        private const val PAUSE = "pause"
        private const val ID = "id"
        private const val ADDRESS = "address"
        private const val TITLE = "title"

        internal var state: MeetingRecorderState? = null
            private set
        internal var onState: ((MeetingRecorderState) -> Unit)? = null
        private var current: MeetingRecorderService? = null

        internal fun report(next: MeetingRecorderState) {
            state = next
            onState?.invoke(next)
        }

        internal fun start(context: Context, meeting: MeetingToRecord) {
            report(MeetingRecorderState(meeting.id, "starting"))
            val intent = Intent(context, MeetingRecorderService::class.java)
                .putExtra(ID, meeting.id).putExtra(ADDRESS, meeting.address).putExtra(TITLE, meeting.title)
            runCatching { context.startForegroundService(intent) }
                .onFailure { report(MeetingRecorderState(meeting.id, "stopped", "unavailable")) }
        }

        internal fun stop() { current?.end() }
    }

    private val main = Handler(Looper.getMainLooper())
    private val tail = MeetingSoundTail()
    private val client by lazy { OkHttpClient.Builder().pingInterval(20, TimeUnit.SECONDS).build() }
    private var meeting: MeetingToRecord? = null
    private var recorder: AudioRecord? = null
    private var awake: PowerManager.WakeLock? = null
    private var socket: WebSocket? = null
    private var ready = false
    private var silenced = false
    private var failures = 0
    private val reconnect = Runnable { connect() }

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == PAUSE) {
            end()
            return START_NOT_STICKY
        }
        val next = MeetingToRecord(
            intent?.getStringExtra(ID).orEmpty(), intent?.getStringExtra(ADDRESS).orEmpty(), intent?.getStringExtra(TITLE).orEmpty(),
        )
        if (meeting != null) end()
        meeting = next
        current = this
        try {
            foreground()
            listen()
        } catch (error: RuntimeException) {
            end(if (error is SecurityException) "denied" else "unavailable")
            return START_NOT_STICKY
        }
        connect()
        return START_NOT_STICKY
    }

    private fun foreground() {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "会议录音", NotificationManager.IMPORTANCE_LOW))
        if (Build.VERSION.SDK_INT >= 30) startForeground(NOTIFICATION, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        else startForeground(NOTIFICATION, notification())
    }

    private fun notification(): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        val pause = PendingIntent.getService(this, 1, Intent(this, MeetingRecorderService::class.java).setAction(PAUSE), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CHANNEL).setSmallIcon(android.R.drawable.presence_audio_online).setOngoing(true)
            .setContentTitle(if (silenced) "会议录音听不到声音" else "正在旁听会议")
            .setContentText(if (silenced) "麦克风正被通话或其他应用占用" else meeting?.title.orEmpty())
            .setContentIntent(open)
            .addAction(Notification.Action.Builder(null, "暂停旁听", pause).build())
            .build()
    }

    @android.annotation.SuppressLint("MissingPermission")
    private fun listen() {
        val format = AudioFormat.Builder().setSampleRate(SOUND_RATE).setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setChannelMask(AudioFormat.CHANNEL_IN_MONO).build()
        val smallest = AudioRecord.getMinBufferSize(SOUND_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val source = AudioRecord.Builder().setAudioSource(MediaRecorder.AudioSource.VOICE_RECOGNITION).setAudioFormat(format)
            .setBufferSizeInBytes(maxOf(smallest, FRAME_BYTES * 12)).build()
        recorder = source
        if (Build.VERSION.SDK_INT >= 29) source.registerAudioRecordingCallback(mainExecutor, sharing)
        source.startRecording()
        check(source.recordingState == AudioRecord.RECORDSTATE_RECORDING) { "microphone in use" }
        awake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "alook:meeting").apply { acquire(LONGEST_MEETING_MS) }
        Thread({ read(source) }, "meeting-sound").start()
    }

    /** A phone call takes the microphone away without an error, only the sound turns silent. */
    private val sharing = object : AudioManager.AudioRecordingCallback() {
        override fun onRecordingConfigChanged(configs: List<AudioRecordingConfiguration>) {
            val now = configs.any { it.clientAudioSessionId == recorder?.audioSessionId && it.isClientSilenced }
            if (now == silenced || meeting == null) return
            silenced = now
            getSystemService(NotificationManager::class.java).notify(NOTIFICATION, notification())
            if (ready) report(if (now) "silenced" else "recording")
        }
    }

    private fun read(source: AudioRecord) {
        while (true) {
            val frame = ByteArray(FRAME_BYTES)
            var filled = 0
            while (filled < frame.size) {
                val got = runCatching { source.read(frame, filled, frame.size - filled) }.getOrDefault(AudioRecord.ERROR)
                if (got <= 0) {
                    main.post { if (recorder === source) end("unavailable") }
                    return
                }
                filled += got
            }
            main.post {
                if (recorder !== source) return@post
                tail.add(frame)
                if (ready) socket?.send(frame.toByteString())
            }
        }
    }

    private fun connect() {
        val target = meeting ?: return
        socket = client.newWebSocket(Request.Builder().url(target.address).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) { webSocket.send(JSONObject().put("type", "record").toString()) }
            override fun onMessage(webSocket: WebSocket, text: String) {
                val message = runCatching { JSONObject(text) }.getOrNull() ?: return
                main.post { if (socket === webSocket) receive(webSocket, message) }
            }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(1000, null); lost(webSocket) }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                val status = response?.code ?: 0
                lost(webSocket, refused = status in 400..499 && status != 408 && status != 429)
            }
        })
    }

    private fun receive(from: WebSocket, message: JSONObject) {
        when (message.optString("type")) {
            "heard" -> tail.settle(message.optLong("ms"))
            "over" -> end(message.optString("reason", "ended"))
            "ready" -> {
                val rest = tail.from(message.optLong("ms"))
                rest.lostUntil?.let { from.send(JSONObject().put("type", "skip").put("ms", it).toString()) }
                rest.frames.forEach { from.send(it.toByteString()) }
                ready = true
                failures = 0
                report(if (silenced) "silenced" else "recording")
            }
        }
    }

    private fun lost(from: WebSocket, refused: Boolean = false) {
        main.post {
            if (socket !== from || meeting == null) return@post
            socket = null
            ready = false
            if (refused) {
                end("ended")
                return@post
            }
            report("reconnecting")
            main.postDelayed(reconnect, (1_000L shl failures.coerceAtMost(4)).coerceAtMost(LONGEST_WAIT_MS))
            failures += 1
        }
    }

    private fun report(phase: String, reason: String? = null) {
        meeting?.let { report(MeetingRecorderState(it.id, phase, reason)) }
    }

    private fun end(reason: String? = null) {
        if (meeting == null) return
        main.removeCallbacks(reconnect)
        val closing = socket
        socket = null
        if (ready && reason == null) closing?.send(JSONObject().put("type", "stop").toString())
        ready = false
        closing?.close(1000, null)
        val source = recorder
        recorder = null
        if (Build.VERSION.SDK_INT >= 29) source?.unregisterAudioRecordingCallback(sharing)
        runCatching { source?.stop() }
        source?.release()
        awake?.let { if (it.isHeld) it.release() }
        awake = null
        report("stopped", reason)
        meeting = null
        if (current === this) current = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        end()
        client.dispatcher.executorService.shutdown()
        super.onDestroy()
    }
}

/** Lets the page start, stop and follow the recording. */
internal class MeetingRecorder private constructor(private val activity: WryActivity, private val webView: WebView) {
    private var page: JavaScriptReplyProxy? = null
    private var asking = false

    private fun send(state: MeetingRecorderState) { runCatching { page?.postMessage(state.json()) } }

    private fun handle(request: MeetingRecorderRequest) {
        when (request) {
            is MeetingRecorderRequest.Start -> start(request.meeting)
            MeetingRecorderRequest.Stop -> MeetingRecorderService.stop()
            MeetingRecorderRequest.State -> MeetingRecorderService.state?.let(::send)
        }
    }

    private fun start(meeting: MeetingToRecord) {
        if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            MeetingRecorderService.start(activity, meeting)
            return
        }
        if (asking) return
        asking = true
        activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO)) { granted ->
            asking = false
            if (granted == true) MeetingRecorderService.start(activity, meeting)
            else MeetingRecorderService.report(MeetingRecorderState(meeting.id, "stopped", "denied"))
        }
    }

    /** The recording itself goes on. */
    fun close() {
        MeetingRecorderService.onState = null
        page = null
        WebViewCompat.removeWebMessageListener(webView, MEETING_RECORDER)
    }

    companion object {
        /** The caller has checked that the WebView supports message listeners. */
        fun attach(activity: Activity, webView: WebView): MeetingRecorder? {
            if (activity !is WryActivity) return null
            val recorder = MeetingRecorder(activity, webView)
            WebViewCompat.addWebMessageListener(webView, MEETING_RECORDER, setOf(PHONE_TOOLS_ORIGIN)) { view, message, origin, mainFrame, reply ->
                if (view !== webView || !mainFrame || origin.toString() != PHONE_TOOLS_ORIGIN ||
                    message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
                val value = runCatching { JSONObject(message.data.orEmpty()) }.getOrNull() ?: return@addWebMessageListener
                val request = meetingRecorderRequest(value.optString("type"), value.optString("meetingId"), value.optString("address"), value.optString("title"))
                    ?: return@addWebMessageListener
                recorder.page = reply
                recorder.handle(request)
            }
            MeetingRecorderService.onState = recorder::send
            return recorder
        }
    }
}
