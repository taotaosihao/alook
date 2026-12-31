package ai.alook.android

import android.content.Context
import java.util.UUID
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt
import org.json.JSONArray
import org.json.JSONObject

/** What the AI does on one call. Without a number the owner places the call in an app such as WhatsApp. The number stays on the phone. */
internal data class OutboundTask(
    val number: String? = null,
    val goal: String = "",
    val facts: String = "",
    val english: Boolean = false,
    /** Names this call to the bot that looks things up for it. */
    val id: String = UUID.randomUUID().toString(),
) {
    /** Said by the owner before the AI joins. */
    val consent: String get() = if (english) "Hello, may my AI assistant ask you a few questions? An online service will process the sound."
        else "您好，我想让 AI 助手问您几个问题，语音会交给云端服务处理，可以吗？"

    private fun forServer() = JSONObject().put("goal", goal.trim()).put("facts", facts.trim())

    fun session(bot: String): JSONObject = JSONObject().put("botUserId", bot).put("phone", forServer())

    /** Without a question the bot gathers what the call may need. */
    fun lookup(bot: String, question: String?): JSONObject = JSONObject().put("botUserId", bot).put("callId", id)
        .put("language", if (english) "en-US" else "zh-CN").put("task", forServer()).apply { if (question != null) put("question", question) }
}

/** A plain phone number. Short numbers such as emergency calls, service codes and pauses are refused. */
internal fun dialableNumber(text: String): String? {
    val compact = text.trim().let { if (it.startsWith("+")) it.replace("(0)", "") else it }.filterNot { it.isWhitespace() || it in "-–()./" }
    return compact.takeIf { it.matches(Regex("\\+?[0-9]{5,15}")) }
}

internal enum class OutboundPhase { WAITING, CONNECTING, TALKING, SUMMING_UP, OVER }

internal enum class OutboundSpeaker { THEM, AI, OWNER }

internal data class OutboundLine(val by: OutboundSpeaker, val text: String)

/** What came out of trying the sound of a call. Nothing of it leaves the phone. */
internal data class OutboundCheck(val running: Boolean, val heard: Boolean = false, val ownerHeard: Boolean = false, val echo: Boolean = false, val overApp: Boolean = false)

internal data class OutboundAnswer(val question: String, val answer: String, val quote: String)

internal data class OutboundReport(val confirmed: List<OutboundAnswer>, val open: List<String>, val owner: List<String>) {
    companion object {
        private fun texts(list: JSONArray?) = (0 until (list?.length() ?: 0)).map { list!!.getString(it) }

        fun from(json: JSONObject): OutboundReport {
            val confirmed = json.getJSONArray("confirmed")
            return OutboundReport(
                (0 until confirmed.length()).map { confirmed.getJSONObject(it) }.map { OutboundAnswer(it.getString("question"), it.getString("answer"), it.getString("quote")) },
                texts(json.optJSONArray("open")), texts(json.optJSONArray("owner")),
            )
        }
    }
}

/** Something the owner had looked up during the call. The AI hears of the answer only when they allow it. */
internal data class OutboundLookup(val question: String, val answer: String? = null, val reason: String? = null)

/** What the bot gathered for a call: what may be told, and what is still missing. */
internal fun gathered(text: String): Pair<List<String>, List<String>> {
    val lines = text.lines().map { it.trim().removePrefix("-").removePrefix("•").trim() }.filter { it.isNotEmpty() && it.trimEnd('。') != "无" }
    val (missing, found) = lines.partition { it.startsWith("缺：") || it.startsWith("缺:") }
    return found to missing.map { it.drop(2).trim() }
}

internal const val MAX_TASK_CHARS = 1_000

/** Adds whole lines as long as there is room, and says how many did not fit. */
internal fun withFacts(facts: String, found: List<String>): Pair<String, Int> {
    var all = facts.trim()
    val fresh = found.filterNot { it in all.lines() }
    val added = fresh.count { line ->
        val next = if (all.isEmpty()) line else "$all\n$line"
        (next.length <= MAX_TASK_CHARS).also { if (it) all = next }
    }
    return all to fresh.size - added
}

/** One call, from its preparation to its result. It lives in memory only. */
internal data class OutboundCall(
    val task: OutboundTask,
    val phase: OutboundPhase = OutboundPhase.WAITING,
    val overApp: Boolean = false,
    val speaking: Boolean = false,
    /** Not a single sound came from the other side for a while. */
    val quiet: Boolean = false,
    /** Nobody answers the AI. They may not hear it. */
    val unheard: Boolean = false,
    /** The owner keeps the AI on the call, but it neither hears nor speaks. */
    val paused: Boolean = false,
    /** The owner speaks along. Only on a call in an app can this be switched here. */
    val microphone: Boolean = true,
    /** The AI hears the owner as well as the other person. */
    val withOwner: Boolean = true,
    val microphoneSilenced: Boolean = false,
    /** The owner hears the AI on this phone. */
    val aloud: Boolean = false,
    val lines: List<OutboundLine> = emptyList(),
    /** Why the AI is not on the call. */
    val reason: String? = null,
    val report: OutboundReport? = null,
    val check: OutboundCheck? = null,
    val lookup: OutboundLookup? = null,
)

/** Adds what was said. The AI's own line arrives again and again while it grows. */
internal fun List<OutboundLine>.plusLine(line: OutboundLine): List<OutboundLine> {
    if (line.text.isBlank()) return this
    val last = lastOrNull()
    val grows = last != null && last.by == OutboundSpeaker.AI && line.by == OutboundSpeaker.AI && (line.text.startsWith(last.text) || last.text.startsWith(line.text))
    return ((if (grows) dropLast(1) else this) + line).takeLast(300)
}

internal fun outboundReportText(chinese: Boolean, task: OutboundTask, report: OutboundReport): String {
    fun say(zh: String, en: String) = if (chinese) zh else en
    val nothing = say("无", "None")
    fun part(title: String, entries: List<String>) = listOf("**$title**") + entries.ifEmpty { listOf(nothing) }.map { "- $it" } + ""
    return (listOf(say("📞 AI 代打电话的结果（AI 整理，可能听错）", "📞 Result of a call by the AI (summed up by AI, may contain mistakes)"), say("要办的事：", "Task: ") + task.goal, "") +
        part(say("已确认", "Confirmed"), report.confirmed.map { "${it.question}${say("：", ": ")}${it.answer}${say("（原话：", " (in their words: ")}${it.quote}${say("）", ")")}" }) +
        part(say("没有问到", "Not answered"), report.open) +
        part(say("等你决定", "For you to decide"), report.owner)).joinToString("\n").trim()
}

internal fun outboundReason(context: Context, code: String): String = with(context) {
    when (code) {
        "taken" -> tr("已由你接手", "You took over")
        "done" -> tr("问完了，可以挂断电话", "Everything is asked. You can hang up")
        "owner" -> tr("需要你接手", "You are needed on the call")
        "lost", "network", "idle" -> tr("语音服务断开了，请你接着说", "The connection was lost. Please go on yourself")
        "call_ended" -> tr("通话已结束", "The call has ended")
        "second_call" -> tr("有另一通电话进来，AI 已停止", "Another call came in, so the AI stopped")
        "no_call" -> tr("还没有接通的电话", "There is no call yet")
        "call_app_unsupported" -> tr("这个应用的通话接不上 AI", "The AI cannot join calls in this app")
        "call_sound_failed" -> tr("通话声音中断了，AI 已停止", "The sound of the call broke off, so the AI stopped")
        "server_old" -> tr("服务器需要先更新才能代聊", "The server has to be updated first")
        "call_sound_unsupported" -> tr("这台手机不允许读写通话声音", "This phone does not allow access to the sound of calls")
        "call_sound_busy", "call_sound_silenced" -> tr("通话声音被占用，请先关掉通话录音", "The sound of the call is in use. Turn call recording off first")
        "call_sound_route" -> tr("声音没有接进电话，AI 已停止", "The sound did not reach the call, so the AI stopped")
        "shizuku_unavailable", "shizuku_service_timeout" -> tr("请先启动 Shizuku", "Start Shizuku first")
        "shizuku_permission_denied" -> tr("请允许 Alook 使用 Shizuku，再试一次", "Allow Alook to use Shizuku, then try again")
        "virtual_display_unsupported" -> tr("需要 Android 14 以上和新版 Shizuku", "This needs Android 14 or later and a recent Shizuku")
        "signed_out" -> tr("请先在 Alook 中登录", "Sign in to Alook first")
        "no_bot" -> tr("请先在快聊中选一个默认助手", "Choose a default bot in Quick chat first")
        "lookup_unsupported" -> tr("这个助手还不能查资料。需要用 Claude、Codex 或 dsh 的助手，并更新它电脑上的 Alook", "This bot cannot look things up yet. It takes a Claude, Codex or dsh bot, and an up-to-date Alook on its computer")
        "computer_offline" -> tr("助手的电脑不在线", "The bot's computer is offline")
        "lookup_failed" -> tr("没有查到，请再试一次", "Nothing was found. Try again")
        "not_set_up" -> tr("服务器还没有配置实时语音", "Live speech is not set up on the server")
        "too_many" -> tr("请求太频繁，请稍后再试", "Too many requests. Try again later")
        else -> tr("没有接通语音服务，请再试一次", "Could not reach the speech service. Try again")
    }
}

/** How loud a piece of sound is, from 0 to 32768. */
internal fun loudness(sound: ByteArray): Double {
    var sum = 0.0
    for (at in 0 until sound.size - 1 step 2) sampleAt(sound, at).let { sum += it * it }
    return sqrt(sum / (sound.size / 2).coerceAtLeast(1))
}

internal fun sampleAt(sound: ByteArray, at: Int): Double = ((sound[at + 1].toInt() shl 8) or (sound[at].toInt() and 0xff)).toDouble()

private const val TONE_HZ = 1_000

/** A soft beep for trying the line. */
internal fun callTone(frame: Int): ByteArray = ByteArray(CALL_FRAME_BYTES).also {
    val samples = it.size / 2
    for (i in 0 until samples) {
        val value = (6_000 * sin(2 * PI * TONE_HZ * (frame * samples + i) / CALL_SOUND_RATE)).toInt()
        it[i * 2] = value.toByte()
        it[i * 2 + 1] = (value shr 8).toByte()
    }
}

/** Whether the beep comes back from the other side. */
internal fun holdsCallTone(sound: ByteArray): Boolean {
    val level = loudness(sound)
    if (level < 60) return false
    var real = 0.0
    var imaginary = 0.0
    for (at in 0 until sound.size - 1 step 2) {
        val angle = 2 * PI * TONE_HZ * (at / 2) / CALL_SOUND_RATE
        real += sampleAt(sound, at) * cos(angle)
        imaginary += sampleAt(sound, at) * sin(angle)
    }
    val tone = sqrt(real * real + imaginary * imaginary) / (sound.size / 2) * sqrt(2.0)
    return tone > level * 0.7
}

/** Notices when somebody speaks while the AI does. It takes a human voice that is loud enough. */
internal class BargeIn(private val frameMs: Int = CALL_FRAME_MS) {
    private val recent = BooleanArray(WINDOW_MS / frameMs)
    private var at = 0
    private var voiced = false
    var level = 0.0
        private set
    var noise = 100.0
        private set
    var voice = 0f
        private set
    /** Somebody speaks right now. */
    var active = false
        private set
    /** Somebody may be speaking. A single “好” is often no voice to the detector, so anything well above the noise counts as well. */
    var audible = false
        private set
    val spokenMs: Int get() = recent.count { it } * frameMs

    /** `voice` is how likely the sound holds one. */
    fun heard(sound: ByteArray, voice: Float, speaking: Boolean) {
        level = loudness(sound)
        this.voice = voice
        voiced = voice >= if (voiced) STILL_VOICE else VOICE
        active = voiced && level > maxOf(noise * 4, 500.0)
        audible = voice >= MAYBE_VOICE || level > maxOf(noise * 3, 120.0)
        noise = if (level < noise) noise * 0.7 + level * 0.3 else minOf(noise * 1.01 + 0.1, 4_000.0)
        if (!speaking) return forget()
        recent[at] = active
        at = (at + 1) % recent.size
    }

    fun forget() = recent.fill(false)

    private companion object {
        const val WINDOW_MS = 800
        const val VOICE = 0.75f
        const val STILL_VOICE = 0.6f
        const val MAYBE_VOICE = 0.5f
    }
}

/** When to tell the server that somebody may be speaking. The speech model reports words in silence, too. */
internal class VoiceMark(private val frameMs: Int = CALL_FRAME_MS) {
    private val recent = BooleanArray(WINDOW_MS / frameMs)
    private var at = 0
    private var toldMs = AGAIN_MS

    fun due(audible: Boolean): Boolean {
        recent[at] = audible
        at = (at + 1) % recent.size
        toldMs = minOf(toldMs + frameMs, AGAIN_MS)
        if (toldMs < AGAIN_MS || recent.count { it } * frameMs < ENOUGH_MS) return false
        toldMs = 0
        return true
    }

    private companion object {
        const val WINDOW_MS = 400
        const val ENOUGH_MS = 80
        const val AGAIN_MS = 480
    }
}

/** Why the AI's voice changed, in numbers only. */
internal data class CutIn(val act: String, val byOwner: Boolean, val ms: Int, val level: Int, val noise: Int, val voice: Float) {
    fun message(): JSONObject = JSONObject().put("type", "cut_in").put("act", act).put("by", if (byOwner) "owner" else "other")
        .put("ms", ms).put("level", level).put("noise", noise).put("voice", (voice * 100).toInt() / 100.0)
}

/**
 * What the AI does when somebody speaks at the same time: it lowers its voice, then waits, and goes on where it was
 * when nothing comes of it. Words that count make the server drop the rest.
 */
internal class Courtesy(private val frameMs: Int = CALL_FRAME_MS) {
    private val other = BargeIn(frameMs)
    private val owner = BargeIn(frameMs)
    private var waitedMs = 0
    private var quietMs = 0
    /** It has waited long enough for a voice that never became words, and says this to its end. */
    private var insists = false
    /** The server has heard words, and finds out what they mean. */
    private var asked = false
    val otherAudible get() = other.audible
    val ownerAudible get() = owner.audible
    @Volatile var softer = false
        private set
    @Volatile var waiting = false
        private set

    @Synchronized
    fun heard(theirs: ByteArray, theirVoice: Float, owners: ByteArray, ownerVoice: Float, speaking: Boolean): CutIn? {
        other.heard(theirs, theirVoice, speaking && !waiting)
        owner.heard(owners, ownerVoice, speaking && !waiting)
        if (waiting) {
            waitedMs += frameMs
            quietMs = if (asked || other.active || owner.active) 0 else quietMs + frameMs
            if (quietMs < GO_ON_MS && waitedMs < LONGEST_MS) return null
            insists = quietMs < GO_ON_MS
            waiting = false
            asked = false
            return note("went_on", waitedMs)
        }
        if (!speaking) insists = false
        val spokenMs = maxOf(other.spokenMs, owner.spokenMs)
        if (spokenMs >= WAIT_MS && !insists) return note("waited", spokenMs).also { stop() }
        val before = softer
        softer = spokenMs >= SOFTER_MS && !insists
        return if (softer && !before) note("softer", spokenMs) else null
    }

    private fun stop() {
        waiting = true
        softer = false
        waitedMs = 0
        quietMs = 0
    }

    /** Words were heard. The AI waits until the server knows what they mean. */
    @Synchronized
    fun hold() {
        stop()
        asked = true
    }

    /** Nobody meant to stop it, so the same voices do not stop it in this line again. Only words still do. */
    @Synchronized
    fun goOn() {
        reset()
        insists = true
    }

    /** What the AI was saying is gone. */
    @Synchronized
    fun reset() {
        other.forget()
        owner.forget()
        waiting = false
        softer = false
        insists = false
        asked = false
    }

    private fun note(act: String, ms: Int): CutIn {
        val byOwner = owner.spokenMs > other.spokenMs
        return with(if (byOwner) owner else other) { CutIn(act, byOwner, ms, level.toInt(), noise.toInt(), voice) }
    }

    private companion object {
        const val SOFTER_MS = 160
        const val WAIT_MS = 640
        const val GO_ON_MS = 2_000
        const val LONGEST_MS = 8_000
    }
}

/** Changes the loudness across a piece of sound, so that nothing clicks. */
internal fun faded(sound: ByteArray, from: Float, to: Float): ByteArray {
    val samples = sound.size / 2
    return ByteArray(sound.size).also {
        for (i in 0 until samples) {
            val value = (sampleAt(sound, i * 2) * (from + (to - from) * (i + 1) / samples)).toInt()
            it[i * 2] = value.toByte()
            it[i * 2 + 1] = (value shr 8).toByte()
        }
    }
}

/** What the AI still has to say, in pieces of one frame. */
internal class SpokenQueue(private val frameBytes: Int = CALL_FRAME_BYTES, private val maxBytes: Int = CALL_SOUND_RATE * 2 * 30) {
    private val pieces = ArrayDeque<ByteArray>()
    private var taken = 0
    private var bytes = 0

    @get:Synchronized val isEmpty: Boolean get() = bytes == 0

    @Synchronized
    fun add(sound: ByteArray) {
        if (sound.isEmpty() || bytes + sound.size > maxBytes) return
        pieces.addLast(sound)
        bytes += sound.size
    }

    /** The next frame, filled up with silence at the end. */
    @Synchronized
    fun next(): ByteArray? {
        if (bytes == 0) return null
        val frame = ByteArray(frameBytes)
        var filled = 0
        while (filled < frameBytes && pieces.isNotEmpty()) {
            val piece = pieces.first()
            val count = minOf(piece.size - taken, frameBytes - filled)
            piece.copyInto(frame, filled, taken, taken + count)
            filled += count
            taken += count
            if (taken == piece.size) {
                pieces.removeFirst()
                taken = 0
            }
        }
        bytes -= filled
        return frame
    }

    @Synchronized
    fun clear() {
        pieces.clear()
        taken = 0
        bytes = 0
    }
}

/** Sound that arrives in pieces of any size. Only the newest of it is kept, so that it never lags behind. */
internal class RecentSound(private val frameBytes: Int = CALL_FRAME_BYTES, private val maxFrames: Int = 3) {
    private var held = ByteArray(0)

    fun add(sound: ByteArray, size: Int) {
        val all = held + sound.copyOf(size)
        held = all.copyOfRange((all.size - frameBytes * maxFrames).coerceAtLeast(0), all.size)
    }

    /** The next frame, or null while there is less than that. */
    fun next(): ByteArray? {
        if (held.size < frameBytes) return null
        val frame = held.copyOf(frameBytes)
        held = held.copyOfRange(frameBytes, held.size)
        return frame
    }

    fun clear() { held = ByteArray(0) }
}
