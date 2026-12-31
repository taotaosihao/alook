package ai.alook.android

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.util.Log
import androidx.annotation.RequiresApi
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONObject

/** A session opens only at the site this app belongs to. */
internal fun outboundAddress(id: String): String? =
    if (id.matches(Regex("[0-9a-f-]{36}"))) "${PHONE_TOOLS_ORIGIN.replace("https://", "wss://")}/api/ws/call?id=$id" else null

/** Asks the server with the owner's default bot. Throws a code for `outboundReason`. */
private fun <T> askWithBot(context: Context, reasons: Map<Int, String>, otherwise: String, ask: (PersonalApi, String) -> T): T {
    val api = PersonalApi().bindSession() ?: error("signed_out")
    try {
        val bot = ScreenBotPreference.id(context) ?: ScreenChats.ownBots(api).firstOrNull()?.getString("id") ?: error("no_bot")
        return ask(api, bot)
    } catch (error: PersonalApiException) {
        error(reasons[error.status] ?: when (error.status) { 401 -> "signed_out"; 404 -> "no_bot"; 429 -> "too_many"; else -> otherwise })
    } catch (_: java.io.IOException) {
        error(otherwise)
    }
}

/** The server waits 100 seconds for the bot. */
private const val LOOKUP_WAIT_MS = 110_000

/** Has the bot look something up. It can only look, and the answer comes to this phone first. */
internal fun lookUp(context: Context, task: OutboundTask, question: String? = null): String =
    askWithBot(context, mapOf(409 to "lookup_unsupported", 503 to "computer_offline"), "lookup_failed") { api, bot ->
        api.request("calls/lookup", task.lookup(bot, question), waitMs = LOOKUP_WAIT_MS).getString("text").trim()
    }

/**
 * Lets the AI speak on a call that the owner placed. Only the owner starts it, on every call anew, and nothing of the
 * call leaves the phone before. Taking over cuts the AI off here, without asking anybody.
 */
class OutboundCallService : Service() {
    companion object {
        private const val CHANNEL = "outbound-call"
        private const val NOTIFICATION = 4106
        private const val TAKE_OVER = "take-over"
        private const val DISMISS = "dismiss"
        private const val TELL = "tell"
        private const val KEEP = "keep"
        private const val READY_MS = 15_000L
        private const val REPORT_MS = 16_000L
        private const val KEPT_MS = 60 * 60_000L
        private const val QUIET_MS = 8_000L
        /** About four seconds of sound that the network did not take. */
        private const val MAX_UNSENT = 256_000L
        /** A gap this long means that the AI is not speaking. */
        private const val PAUSE_FRAMES = 8
        /** How loud the AI stays while it is not clear whether somebody cuts in. */
        private const val SOFT = 0.4f
        private const val TAG = "AlookCall"

        private val state = MutableStateFlow<OutboundCall?>(null)
        internal val call: StateFlow<OutboundCall?> = state
        private var current: OutboundCallService? = null
        internal val running: OutboundCallService? get() = current

        internal fun prepare(context: Context, task: OutboundTask) {
            state.value = OutboundCall(task)
            context.startForegroundService(Intent(context, OutboundCallService::class.java))
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    /** One after the other, so that the last tap wins. */
    private val orders = Dispatchers.IO.limitedParallelism(1)
    private val client by lazy { OkHttpClient.Builder().pingInterval(5, TimeUnit.SECONDS).build() }
    private val audio by lazy { getSystemService(AudioManager::class.java) }
    private var work: Job? = null
    private var talk: Talk? = null
    private var looking: Job? = null
    private var awake: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        current = this
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, tr("代打电话", "Calls by the AI"), NotificationManager.IMPORTANCE_HIGH).apply {
                setSound(null, null)
                enableVibration(true)
            },
        )
        if (Build.VERSION.SDK_INT >= 34) startForeground(NOTIFICATION, notification(false), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(NOTIFICATION, notification(false))
        when (intent?.action) {
            TAKE_OVER -> takeOver()
            DISMISS -> dismiss()
            TELL -> answerLookup(tell = true)
            KEEP -> answerLookup(tell = false)
            else -> if (state.value == null) dismiss() else work?.cancel()
        }
        return START_NOT_STICKY
    }

    private fun update(change: OutboundCall.() -> OutboundCall) {
        val before = state.value ?: return
        val after = before.change()
        state.value = after
        if (before.phase != after.phase || before.reason != after.reason || before.paused != after.paused || before.lookup != after.lookup || before.unheard != after.unheard) {
            val found = after.lookup?.answer != null && before.lookup != after.lookup
            val unheard = after.unheard && !before.unheard
            getSystemService(NotificationManager::class.java).notify(NOTIFICATION, notification(alert = found || unheard || (after.reason != null && after.reason != "taken")))
        }
    }

    private fun notification(alert: Boolean): Notification {
        val now = state.value
        fun page(action: String?) = PendingIntent.getActivity(this, if (action == null) 0 else 1, OutboundCallPage.intent(this, action), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        fun order(action: String, code: Int) = PendingIntent.getService(this, code, Intent(this, OutboundCallService::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE)
        val reason = now?.reason?.let { outboundReason(this, it) }
        val (title, text) = when (now?.phase) {
            null, OutboundPhase.WAITING -> (reason ?: tr("等你接通电话", "Waiting for your call")) to
                tr("对方同意后，点「开始代聊」", "Once they agree, tap “Let the AI talk”")
            OutboundPhase.CONNECTING -> tr("AI 正在接入", "The AI is joining") to tr("请等一下", "One moment")
            OutboundPhase.TALKING -> now.lookup?.answer?.let { tr("查到了，要告诉对方吗？", "Found. May the AI tell them?") to it } ?: when {
                now.paused -> tr("AI 已暂停", "The AI is paused") to now.task.goal
                now.unheard -> tr("对方可能听不到 AI", "They may not hear the AI") to tr("对方一直没有回应。你可以直接问一句，或者点「我来接」", "No answer so far. Ask them yourself, or take over")
                else -> tr("AI 正在代聊", "The AI is on the call") to now.task.goal
            }
            else -> reason.orEmpty() to tr("点开看结果", "Tap to see the result")
        }
        val builder = Notification.Builder(this, CHANNEL).setSmallIcon(android.R.drawable.sym_action_call).setOngoing(true)
            .setOnlyAlertOnce(!alert).setContentTitle(title).setContentText(text).setContentIntent(page(null))
        fun add(label: String, intent: PendingIntent, unlocked: Boolean = false) {
            builder.addAction(Notification.Action.Builder(null, label, intent).apply { if (unlocked && Build.VERSION.SDK_INT >= 31) setAuthenticationRequired(true) }.build())
        }
        when (now?.phase) {
            null, OutboundPhase.WAITING -> {
                add(tr("开始代聊", "Let the AI talk"), page(OutboundCallPage.BEGIN))
                add(tr("取消", "Cancel"), order(DISMISS, 2))
            }
            OutboundPhase.CONNECTING, OutboundPhase.TALKING -> {
                if (now.lookup?.answer != null) {
                    builder.setStyle(Notification.BigTextStyle().bigText(text))
                    add(tr("告诉对方", "Tell them"), order(TELL, 4), unlocked = true)
                    add(tr("先不说", "Not now"), order(KEEP, 5))
                }
                add(tr("我来接", "Take over"), order(TAKE_OVER, 3))
            }
            else -> add(tr("关闭", "Close"), order(DISMISS, 2))
        }
        return builder.build()
    }

    /** Says why nothing can start now, or null. */
    private fun obstacle(task: OutboundTask): String? {
        val mode = audio.mode
        return if (mode == AudioManager.MODE_IN_CALL || (task.number == null && mode == AudioManager.MODE_IN_COMMUNICATION)) null else "no_call"
    }

    /** The owner says that the other person agreed. */
    internal fun begin() {
        val now = state.value ?: return
        if (now.phase != OutboundPhase.WAITING || now.check?.running == true) return
        obstacle(now.task)?.let { reason -> return update { copy(reason = reason) } }
        update { OutboundCall(task, OutboundPhase.CONNECTING, withOwner = withOwner) }
        val next = Talk(ShizukuCallAudio(this))
        talk = next
        work = scope.launch {
            try {
                coroutineScope {
                    val service = async { next.sound.connect() }
                    val voices = async(Dispatchers.IO) { next.prepare() }
                    next.connect(withContext(Dispatchers.IO) { session(now.task) }, now.task)
                    withTimeoutOrNull(READY_MS) { next.ready.await() } ?: error("lost")
                    service.await()
                    voices.await()
                }
                // Until here the call was left alone.
                val overApp = next.sound.open(simOnly = now.task.number != null)
                awake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "alook:call").apply { stayAwake() }
                next.start(overApp)
                // Over the SIM card the loudspeaker would carry the AI into the call a second time.
                val onLoudspeaker = Build.VERSION.SDK_INT >= 31 && audio.communicationDevice?.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
                update { copy(phase = OutboundPhase.TALKING, overApp = overApp, aloud = overApp || !onLoudspeaker) }
                tellOwnerWishes()
            } catch (error: Exception) {
                next.cut()
                next.drop()
                // Given up meanwhile. By now another one may have begun.
                if (talk !== next) return@launch
                talk = null
                rest()
                update { copy(phase = OutboundPhase.WAITING, reason = error.message ?: "lost") }
            }
        }
    }

    private fun session(task: OutboundTask): String = askWithBot(this, mapOf(501 to "not_set_up"), "lost") { api, bot ->
        outboundAddress(api.request("calls/session", task.session(bot)).getString("id")) ?: error("lost")
    }

    internal fun takeOver() {
        when (state.value?.phase) {
            OutboundPhase.CONNECTING -> {
                work?.cancel()
                talk?.cut()
                talk?.drop()
                talk = null
                rest()
                update { copy(phase = OutboundPhase.WAITING, reason = null) }
            }
            OutboundPhase.TALKING -> leave("taken")
            else -> Unit
        }
    }

    internal fun pause(paused: Boolean) {
        val active = talk ?: return
        if (state.value?.phase != OutboundPhase.TALKING) return
        active.pause(paused)
        update { copy(paused = paused, speaking = false) }
    }

    internal fun microphone(on: Boolean) = wish { copy(microphone = on) }

    internal fun withOwner(on: Boolean) = wish { copy(withOwner = on) }

    internal fun aloud(on: Boolean) = wish { copy(aloud = on) }

    private fun wish(change: OutboundCall.() -> OutboundCall) {
        update(change)
        tellOwnerWishes()
    }

    private fun tellOwnerWishes() {
        val active = talk ?: return
        val now = state.value?.takeIf { it.phase == OutboundPhase.TALKING } ?: return
        scope.launch(orders) { active.sound.owner(toOther = now.microphone, toAi = now.withOwner, hearsAi = now.aloud) }
    }

    /** The owner asked for it on the call. */
    private fun look(question: String) {
        val active = talk ?: return
        val task = state.value?.task ?: return
        looking?.cancel()
        update { copy(lookup = OutboundLookup(question)) }
        looking = scope.launch {
            val found = try {
                OutboundLookup(question, answer = withContext(Dispatchers.IO) { lookUp(this@OutboundCallService, task, question) }.ifEmpty { error("lookup_failed") })
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                active.found("")
                OutboundLookup(question, reason = error.message ?: "lookup_failed")
            }
            update { copy(lookup = found) }
        }
    }

    /** The AI hears what was found only when the owner allows it. */
    internal fun answerLookup(tell: Boolean) {
        val lookup = state.value?.lookup ?: return
        if (tell && lookup.answer == null) return
        looking?.cancel()
        if (lookup.reason == null) talk?.found(if (tell) lookup.answer.orEmpty() else "")
        update { copy(lookup = null) }
    }

    /** The AI is off the call from the first line on. What follows is only the result. */
    private fun leave(reason: String) {
        val ended = talk ?: return
        talk = null
        looking?.cancel()
        ended.cut()
        update { copy(phase = OutboundPhase.SUMMING_UP, reason = reason, speaking = false, paused = false, unheard = false, lookup = null) }
        work = scope.launch {
            val report = try {
                withTimeoutOrNull(REPORT_MS) {
                    ended.finish()
                    ended.report.await()
                }
            } finally {
                ended.drop()
                rest()
            }
            update { copy(phase = OutboundPhase.OVER, report = report) }
            delay(KEPT_MS)
            dismiss()
        }
    }

    /** As long as the call lasts. `rest` ends it. */
    @SuppressLint("WakelockTimeout")
    private fun PowerManager.WakeLock.stayAwake() = acquire()

    private fun rest() {
        awake?.let { if (it.isHeld) it.release() }
        awake = null
    }

    /** Beeps into the call and listens for the other side. Nothing leaves the phone. */
    internal fun check() {
        val now = state.value ?: return
        if (now.phase != OutboundPhase.WAITING || now.check?.running == true) return
        obstacle(now.task)?.let { reason -> return update { copy(reason = reason) } }
        update { copy(reason = null, check = OutboundCheck(running = true)) }
        val sound = ShizukuCallAudio(this)
        var player: CallPlayer? = null
        work = scope.launch {
            try {
                sound.connect()
                val overApp = sound.open(simOnly = now.task.number != null)
                // Both sides still have to hear each other, or nobody says anything to test with.
                if (overApp && Build.VERSION.SDK_INT >= 31) player = CallPlayer(this@OutboundCallService, audio, playsOther = true)
                val result = withContext(Dispatchers.IO) {
                    sound.owner(toOther = true, toAi = now.withOwner, hearsAi = false)
                    tryLine(sound) { player?.playOther(it) }
                }
                update { copy(check = result.copy(overApp = overApp)) }
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                update { copy(check = null, reason = error.message ?: "lost") }
            } finally {
                Thread {
                    sound.close()
                    player?.close()
                }.start()
            }
        }
    }

    private suspend fun tryLine(sound: ShizukuCallAudio, play: (ByteArray) -> Unit): OutboundCheck = coroutineScope {
        val frames = 7_000 / CALL_FRAME_MS
        val speaking = async(Dispatchers.IO) {
            for (frame in 0 until frames) {
                ensureActive()
                val at = frame * CALL_FRAME_MS
                val beeps = at >= 1_000 && at < 4_000 && at % 1_000 < 400
                if (!sound.write(if (beeps) callTone(frame) else ByteArray(CALL_FRAME_BYTES))) break
            }
        }
        var voice = 0
        var beeps = 0
        var owner = 0
        repeat(frames) {
            ensureActive()
            val (frame, own) = bothSides(sound.read() ?: error(sound.problem() ?: "call_ended"))
            play(frame)
            if (loudness(own) > 200) owner++
            if (holdsCallTone(frame)) beeps++ else if (loudness(frame) > 200) voice++
        }
        speaking.await()
        OutboundCheck(running = false, heard = voice >= 5, ownerHeard = owner >= 5, echo = beeps >= 5)
    }

    internal fun dismiss() {
        work?.cancel()
        talk?.let {
            it.cut()
            it.drop()
        }
        talk = null
        rest()
        state.value = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        talk?.let {
            it.cut()
            it.drop()
        }
        talk = null
        scope.cancel()
        rest()
        state.value = null
        if (current === this) current = null
        client.dispatcher.executorService.shutdown()
        super.onDestroy()
    }

    /** The AI on the line. Everything it hears and says passes through here. */
    private inner class Talk(val sound: ShizukuCallAudio) : WebSocketListener() {
        val ready = CompletableDeferred<Unit>()
        val report = CompletableDeferred<OutboundReport?>()
        private val spoken = SpokenQueue()
        private val courtesy = Courtesy()
        private val otherMark = VoiceMark()
        private val ownerMark = VoiceMark()
        private lateinit var otherVoice: VoiceDetector
        private lateinit var ownerVoice: VoiceDetector
        private lateinit var task: OutboundTask
        private var socket: WebSocket? = null
        private var player: CallPlayer? = null
        @Volatile private var open = false
        @Volatile private var paused = false
        @Volatile private var speaking = false
        /** What still arrives belongs to a sentence that was cut off. */
        @Volatile private var stopping = false
        /** The AI has said its last line. It ends once that is played. */
        @Volatile private var last: String? = null

        fun prepare() {
            val model = VoiceModel(assets.open("silero-vad-16k.bin").use { it.readBytes() })
            otherVoice = VoiceDetector(model)
            ownerVoice = VoiceDetector(model)
        }

        fun connect(address: String, task: OutboundTask) {
            this.task = task
            socket = client.newWebSocket(Request.Builder().url(address).build(), this)
        }

        fun start(overApp: Boolean) {
            open = true
            player = if (Build.VERSION.SDK_INT >= 31) CallPlayer(this@OutboundCallService, audio, playsOther = overApp) else null
            Thread(::hear, "call-hear").start()
            Thread(::speak, "call-speak").start()
        }

        private fun hear() {
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
            var soundAt = SystemClock.elapsedRealtime()
            var checkedAt = soundAt
            // Keeps the line open while the AI is paused. What is said then stays on the phone.
            val silence = ByteArray(CALL_FRAME_BYTES * 2)
            while (open) {
                val frame = sound.read() ?: return lose(sound.problem() ?: "call_ended")
                if (!open) return
                val (other, owner) = bothSides(frame)
                player?.playOther(other)
                val now = SystemClock.elapsedRealtime()
                if (other.any { it.toInt() != 0 }) soundAt = now
                if (now - checkedAt >= 1_000) {
                    checkedAt = now
                    val quiet = now - soundAt > QUIET_MS
                    val silenced = sound.microphoneSilenced()
                    main.post { if (talk === this && state.value?.let { it.quiet != quiet || it.microphoneSilenced != silenced } == true) update { copy(quiet = quiet, microphoneSilenced = silenced) } }
                }
                if (last != null) continue
                if (!paused) {
                    val cutIn = courtesy.heard(other, otherVoice.heard(other), owner, ownerVoice.heard(owner), speaking || !spoken.isEmpty)
                    if (otherMark.due(courtesy.otherAudible)) tellVoice("other")
                    if (ownerMark.due(courtesy.ownerAudible)) tellVoice("owner")
                    cutIn?.let {
                        Log.i(TAG, it.toString())
                        socket?.send(it.message().toString())
                    }
                }
                val line = socket ?: return
                if (line.queueSize() > MAX_UNSENT || !line.send((if (paused) silence else frame).toByteString())) return lose("network")
            }
        }

        private fun tellVoice(by: String) { socket?.send(JSONObject().put("type", "voice").put("by", by).toString()) }

        private fun speak() {
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
            val silence = ByteArray(CALL_FRAME_BYTES)
            var silentFrames = PAUSE_FRAMES
            var volume = 1f
            while (open) {
                val piece = if ((courtesy.waiting && last == null) || paused) null else spoken.next()
                val wanted = if (courtesy.softer && last == null) SOFT else 1f
                val next = if (piece == null || (volume == 1f && wanted == 1f)) piece else faded(piece, volume, wanted)
                volume = wanted
                if (!sound.write(next ?: silence)) return lose(sound.problem() ?: "call_ended")
                if (state.value?.aloud == true) next?.let { player?.playAi(it) }
                silentFrames = if (next == null) silentFrames + 1 else 0
                val speaks = silentFrames < PAUSE_FRAMES
                if (speaks != speaking) {
                    speaking = speaks
                    main.post { if (talk === this) update { copy(speaking = speaks) } }
                }
                val reason = last
                if (reason != null && silentFrames >= PAUSE_FRAMES) return lose(reason)
            }
        }

        private fun stopSpeaking() {
            stopping = true
            spoken.clear()
            courtesy.reset()
            socket?.send(JSONObject().put("type", "interrupt").toString())
        }

        fun pause(on: Boolean) {
            if (on) stopSpeaking()
            paused = on
            socket?.send(JSONObject().put("type", "pause").put("on", on).toString())
        }

        fun found(text: String) { socket?.send(JSONObject().put("type", "found").put("text", text.take(2_000)).toString()) }

        private fun lose(reason: String) { main.post { if (talk === this) leave(reason) } }

        /** Neither hears nor says anything from here on. */
        fun cut() {
            open = false
            spoken.clear()
            Thread {
                sound.close()
                player?.close()
            }.start()
        }

        fun finish() {
            if (socket?.send(JSONObject().put("type", "finish").toString()) != true) report.complete(null)
        }

        fun drop() { socket?.close(1000, null) }

        override fun onOpen(webSocket: WebSocket, response: Response) {
            webSocket.send(JSONObject().put("type", "start").put("language", if (task.english) "en-US" else "zh-CN").put("history", org.json.JSONArray()).put("voices", true).toString())
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            // The number in front tells pieces of speech apart, which a phone call does not need.
            if (stopping || paused || bytes.size <= 4) return
            spoken.add(bytes.substring(4).toByteArray())
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            val message = runCatching { JSONObject(text) }.getOrNull() ?: return
            when (message.optString("type")) {
                // A server that does not know phone calls would let the ordinary chat voice speak to a stranger.
                "ready" -> if (message.optBoolean("phone")) ready.complete(Unit) else ready.completeExceptionally(IllegalStateException("server_old"))
                "hold" -> courtesy.hold()
                "go_on" -> courtesy.goOn()
                "clear" -> {
                    spoken.clear()
                    courtesy.reset()
                    stopping = false
                }
                "asked" -> show(OutboundLine(if (message.optBoolean("owner")) OutboundSpeaker.OWNER else OutboundSpeaker.THEM, message.optString("text")))
                "quick" -> show(OutboundLine(OutboundSpeaker.AI, message.optString("text")))
                "unheard" -> main.post { if (talk === this) update { copy(unheard = true) } }
                "lookup" -> message.optString("text").takeIf { it.isNotBlank() }?.let { question -> main.post { if (talk === this) look(question) } }
                "over" -> {
                    val reason = message.optString("reason", "lost")
                    if (!ready.isCompleted) ready.completeExceptionally(IllegalStateException("lost"))
                    last = reason
                }
                "report" -> report.complete(message.optJSONObject("report")?.let { runCatching { OutboundReport.from(it) }.getOrNull() })
            }
        }

        private fun show(line: OutboundLine) { main.post { if (talk === this) update { copy(lines = lines.plusLine(line), unheard = unheard && line.by != OutboundSpeaker.THEM) } } }

        private fun gone() {
            ready.completeExceptionally(IllegalStateException("lost"))
            report.complete(null)
            // After the last line the server may close first. The line is still played.
            if (last == null && open) lose("network")
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
            gone()
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = gone()
    }
}

/** Plays the call to the owner, where they hear calls: at the ear, on the speaker or in a headset. */
@RequiresApi(31)
private class CallPlayer(context: Context, private val audio: AudioManager, private val playsOther: Boolean) {
    private val ai = player()
    private val other = if (playsOther) player() else null
    private val follow = AudioManager.OnCommunicationDeviceChangedListener(::moveTo)
    @Volatile private var closed = false

    init {
        moveTo(audio.communicationDevice)
        audio.addOnCommunicationDeviceChangedListener(context.mainExecutor, follow)
    }

    /** Not as the sound of a call, which would be taken for the other person and go round in circles. */
    private fun player(): AudioTrack {
        val smallest = AudioTrack.getMinBufferSize(CALL_SOUND_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        return AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setAudioFormat(AudioFormat.Builder().setSampleRate(CALL_SOUND_RATE).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setBufferSizeInBytes(maxOf(smallest, CALL_FRAME_BYTES * 4)).build().apply {
                // Otherwise it waits for a full buffer, and the end of a short word is never heard.
                setStartThresholdInFrames(CALL_FRAME_BYTES)
                play()
            }
    }

    private fun moveTo(device: AudioDeviceInfo?) {
        if (device == null) return
        ai.setPreferredDevice(device)
        other?.setPreferredDevice(device)
    }

    fun playOther(sound: ByteArray) = play(other, sound)
    fun playAi(sound: ByteArray) = play(ai, sound)

    private fun play(track: AudioTrack?, sound: ByteArray) {
        if (!closed) runCatching { track?.write(sound, 0, sound.size, AudioTrack.WRITE_NON_BLOCKING) }
    }

    fun close() {
        closed = true
        runCatching { audio.removeOnCommunicationDeviceChangedListener(follow) }
        for (track in listOfNotNull(ai, other)) {
            runCatching { track.pause() }
            track.release()
        }
    }
}
