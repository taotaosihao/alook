package ai.alook.android

import android.annotation.SuppressLint
import android.content.Context
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.os.Binder
import android.os.IBinder
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.telephony.TelephonyManager
import android.util.Log
import android.view.Display
import android.view.Surface
import androidx.annotation.Keep
import java.lang.reflect.InvocationTargetException
import java.util.concurrent.ArrayBlockingQueue
import kotlin.system.exitProcess

internal const val CALL_SOUND_RATE = 16_000
internal const val CALL_FRAME_MS = 40
internal const val CALL_FRAME_BYTES = CALL_SOUND_RATE / 1_000 * 2 * CALL_FRAME_MS

/** Two sounds of the same length as the left and the right channel of one. */
internal fun sideBySide(left: ByteArray, right: ByteArray): ByteArray = ByteArray(left.size * 2) { (if (it % 4 < 2) left else right)[it / 4 * 2 + it % 2] }

internal fun bothSides(sound: ByteArray): Pair<ByteArray, ByteArray> {
    fun side(from: Int) = ByteArray(sound.size / 2) { sound[it / 2 * 4 + it % 2 + from] }
    return side(0) to side(2)
}

/** Two voices of the same length in one. */
internal fun mixed(sound: ByteArray, other: ByteArray): ByteArray = sound.copyOf().also {
    for (at in it.indices step 2) {
        val sum = (sampleAt(it, at) + sampleAt(other, at)).toInt().coerceIn(-32_768, 32_767)
        it[at] = sum.toByte()
        it[at + 1] = (sum shr 8).toByte()
    }
}

/**
 * Hears and speaks on a call that is already going on, which takes the rights of the ADB shell. It cannot dial or hang up.
 * On the SIM card the microphone and the speaker stay part of the call, and the microphone is only read along for the AI.
 * In an app such as WhatsApp this takes the place of both: the owner's microphone is mixed in here, and the app plays the
 * call to the owner. When it only listens, it takes a copy of the sound and leaves the call as it is.
 * For a recording of the call it can copy the screen as well.
 */
@Keep
@SuppressLint("PrivateApi", "DiscouragedPrivateApi", "MissingPermission")
class ShizukuCallAudioService(app: Context) : IShizukuCallAudio.Stub() {
    private val ownerUid = app.applicationInfo.uid
    private val shell by lazy { ShizukuPlatform.ShellContext.create().apply { speakForProcess() } }
    private val audio by lazy { manager(AudioManager::class.java) }
    private val telephony by lazy { manager(TelephonyManager::class.java) }
    @Volatile private var line: Line? = null
    @Volatile private var problem: String? = null
    private var screen: ScreenCopy? = null

    private fun <T> manager(type: Class<T>): T = type.getDeclaredConstructor(Context::class.java).apply { isAccessible = true }.newInstance(shell)

    private inline fun <T> fromOwner(action: () -> T): T = shellCall(ownerUid, TAG, "call_sound_failed", action)

    @Synchronized
    override fun open(owner: IBinder, simOnly: Boolean, listen: Boolean): Boolean = fromOwner {
        demand(line == null, "call_sound_busy")
        problem = null
        val overApp = audio.mode == AudioManager.MODE_IN_COMMUNICATION
        demand(audio.mode == AudioManager.MODE_IN_CALL || (overApp && !simOnly), "no_call")
        val next = Line(owner, overApp, listen)
        try {
            next.start()
            owner.linkToDeath(next, 0)
        } catch (error: Exception) {
            next.release()
            throw error
        }
        line = next
        overApp
    }

    override fun read(): ByteArray? = fromOwner {
        val current = line ?: return@fromOwner null
        val reason = current.trouble()
        val frame = if (reason == null) current.read() else null
        if (frame == null) fail(current, reason)
        frame
    }

    override fun write(sound: ByteArray): Boolean = fromOwner {
        val current = line ?: return@fromOwner false
        val written = sound.size == CALL_FRAME_BYTES && current.write(sound)
        if (!written) fail(current, null)
        written
    }

    /** The end of a call shows as a failure too, so it is looked up again before anything else gets the blame. */
    @Synchronized
    private fun fail(current: Line, reason: String?) {
        if (line !== current) return
        problem = reason ?: current.trouble(now = true) ?: "call_sound_failed"
        close(current)
    }

    override fun close(): Unit = fromOwner {
        line?.let(::close)
        closeScreen()
    }

    @Synchronized
    override fun copyScreen(owner: IBinder, surface: Surface, width: Int, height: Int): Unit = shellCall(ownerUid, TAG, "tape_blind") {
        closeScreen()
        val next = ScreenCopy(owner, surface, width, height)
        screen = next
        try {
            owner.linkToDeath(next, 0)
        } catch (error: Exception) {
            closeScreen()
            throw error
        }
    }

    @Synchronized
    private fun closeScreen() {
        screen?.release()
        screen = null
    }

    override fun problem(): String? = fromOwner { problem }

    override fun owner(toOther: Boolean, toAi: Boolean, hearsAi: Boolean): Unit = fromOwner { line?.owner(toOther, toAi, hearsAi) }

    override fun microphoneSilenced(): Boolean = fromOwner { line?.ownerSilenced == true }

    override fun playsHere(): Boolean = fromOwner { line?.playsHere == true }

    override fun destroy() {
        if (Binder.getCallingUid() != Process.myUid()) return
        line?.let(::close)
        closeScreen()
        exitProcess(0)
    }

    @Synchronized
    private fun close(current: Line) {
        if (line === current) line = null
        current.release()
    }

    private inline fun <reified T> callSound(method: String, channels: Int): T {
        val format = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(CALL_SOUND_RATE).setChannelMask(channels).build()
        try {
            return AudioManager::class.java.getMethod(method, AudioFormat::class.java).invoke(audio, format) as T
        } catch (error: InvocationTargetException) {
            Log.w(TAG, "$method (${error.cause?.javaClass?.simpleName}: ${error.cause?.message})")
            throw ShizukuDisplayFailure("call_sound_unsupported")
        }
    }

    /** What an app plays from the other person, once more. The app goes on with its own microphone and its own sound. */
    private inner class Copy {
        private val policy: Any
        val record: AudioRecord

        init {
            val format = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(CALL_SOUND_RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()
            val sound = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).build()
            fun type(name: String) = Class.forName("android.media.audiopolicy.$name")
            fun Any.with(method: String, type: Class<*>, value: Any) = apply { javaClass.getMethod(method, type).invoke(this, value) }
            fun Any.built(): Any = javaClass.getMethod("build").invoke(this)!!
            val rules = type("AudioMixingRule\$Builder").getConstructor().newInstance()
            rules.javaClass.getMethod("addRule", AudioAttributes::class.java, Int::class.java).invoke(rules, sound, RULE_MATCH_USAGE)
            val rule = rules.with("voiceCommunicationCaptureAllowed", Boolean::class.java, true).built()
            val mix = type("AudioMix\$Builder").getConstructor(type("AudioMixingRule")).newInstance(rule)
                .with("setFormat", AudioFormat::class.java, format).with("setRouteFlags", Int::class.java, ROUTE_COPY).built()
            policy = type("AudioPolicy\$Builder").getConstructor(Context::class.java).newInstance(shell)
                .with("addMix", type("AudioMix"), mix).with("setLooper", Looper::class.java, Looper.getMainLooper()).built()
            check(AudioManager::class.java.getMethod("registerAudioPolicy", type("AudioPolicy")).invoke(audio, policy) == 0) { "refused" }
            var made: AudioRecord? = null
            try {
                made = policy.javaClass.getMethod("createAudioRecordSink", type("AudioMix")).invoke(policy, mix) as AudioRecord?
                checkNotNull(made).startRecording()
                check(made.recordingState == AudioRecord.RECORDSTATE_RECORDING) { "silent" }
            } catch (error: Exception) {
                made?.release()
                unregister()
                throw error
            }
            record = made
        }

        private fun unregister() { runCatching { AudioManager::class.java.getMethod("unregisterAudioPolicy", policy.javaClass).invoke(audio, policy) } }

        fun release() {
            runCatching { record.stop() }
            record.release()
            unregister()
        }
    }

    /** The way that a screen sharing tool of the ADB shell takes. It needs no question of the system on every call. */
    private inner class ScreenCopy(private val owner: IBinder, private val surface: Surface, width: Int, height: Int) : IBinder.DeathRecipient {
        private val display = checkNotNull(DisplayManager::class.java.getMethod("createVirtualDisplay", String::class.java, Int::class.java, Int::class.java, Int::class.java, Surface::class.java)
            .invoke(null, "Alook call recording", width, height, Display.DEFAULT_DISPLAY, surface) as VirtualDisplay?)

        fun release() {
            runCatching { owner.unlinkToDeath(this, 0) }
            display.release()
            surface.release()
        }

        override fun binderDied() = closeScreen()
    }

    private inner class Line(val owner: IBinder, private val overApp: Boolean, private val listens: Boolean) : IBinder.DeathRecipient {
        private var record: AudioRecord? = null
        private var copy: Copy? = null
        /** How long not a single sound has come through the copy, counted in frames. */
        private var emptyFrames = 0
        @Volatile var playsHere = false
            private set
        private var track: AudioTrack? = null
        private var checkedAt = 0L
        @Volatile private var microphone: AudioRecord? = null
        private val caught = ByteArray(CALL_FRAME_BYTES * 4)
        private val said = RecentSound()
        /** The owner's voice on its way into a call in an app. */
        private val forOther = ArrayBlockingQueue<ByteArray>(3)
        @Volatile private var onLoudspeaker = false
        @Volatile private var loudUntil = 0L
        @Volatile private var closed = false
        @Volatile private var toOther = false
        @Volatile private var toAi = false
        @Volatile private var hearsAi = false
        @Volatile var ownerSilenced = false
            private set

        private fun takeSound() = callSound<AudioRecord>("getCallDownlinkExtractionAudioRecord", AudioFormat.CHANNEL_IN_MONO)

        /** Leaves the owner's microphone to the call. Not every phone hands out a copy, so the sound itself is the second choice. */
        private fun listen() {
            if (overApp) copy = try { Copy() } catch (error: Exception) {
                Log.w(TAG, "no copy (${(error.cause ?: error).message})")
                null
            }
            copy?.let {
                record = it.record
                return
            }
            val heard = takeSound().also { record = it }
            heard.startRecording()
            demand(heard.recordingState == AudioRecord.RECORDSTATE_RECORDING, "call_sound_busy")
            playsHere = overApp
        }

        /** The phone takes the order for a copy, but nothing arrives. */
        private fun giveUpOnCopy() {
            emptyFrames = 0
            val heard = runCatching { takeSound().apply { startRecording() } }.getOrNull() ?: return
            if (heard.recordingState != AudioRecord.RECORDSTATE_RECORDING) return heard.release()
            Log.w(TAG, "the copy stayed empty")
            record = heard
            playsHere = true
            copy?.release()
            copy = null
            // The call may have ended in between.
            if (closed) end(heard)
        }

        fun start() {
            if (listens) return listen()
            val heard = takeSound().also { record = it }
            val spoken = callSound<AudioTrack>("getCallUplinkInjectionAudioTrack", AudioFormat.CHANNEL_OUT_STEREO).also { track = it }
            if (!overApp) {
                val port = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).firstOrNull { it.type == AudioDeviceInfo.TYPE_TELEPHONY }
                demand(port != null && spoken.setPreferredDevice(port), "call_sound_route")
            }
            heard.startRecording()
            demand(heard.recordingState == AudioRecord.RECORDSTATE_RECORDING, "call_sound_busy")
            spoken.play()
            // Silence first. Nothing is said until it is certain that it goes into the call and not out of the speaker.
            var tries = 0
            do demand(write(silence) && tries++ < ROUTE_TRIES, if (overApp) "call_app_unsupported" else "call_sound_route")
            while (if (overApp) !reachesApp() else route() != AudioDeviceInfo.TYPE_TELEPHONY)
        }

        /** The app now records what is spoken here. Some apps record in a way that the system does not redirect. */
        private fun reachesApp() = audio.activeRecordingConfigurations.any {
            it.clientAudioSource == MediaRecorder.AudioSource.VOICE_COMMUNICATION &&
                it.audioDevice.let { device -> device == null || device.type == AudioDeviceInfo.TYPE_REMOTE_SUBMIX }
        }

        private fun route(): Int? = track?.routedDevice?.type

        /** Why the AI has to stop. Asked with every piece of sound, and looked up twice a second. */
        fun trouble(now: Boolean = false): String? {
            val time = SystemClock.elapsedRealtime()
            if (!now && time - checkedAt < CHECK_MS) return null
            checkedAt = time
            onLoudspeaker = audio.communicationDevice?.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
            microphone?.let { ownerSilenced = it.activeRecordingConfiguration?.isClientSilenced == true }
            return when {
                // Ringing changes the mode as well.
                @Suppress("DEPRECATION") (runCatching { telephony.callState }.getOrNull() == TelephonyManager.CALL_STATE_RINGING) -> "second_call"
                audio.mode != (if (overApp) AudioManager.MODE_IN_COMMUNICATION else AudioManager.MODE_IN_CALL) -> "call_ended"
                !overApp && !listens && route() != AudioDeviceInfo.TYPE_TELEPHONY -> "call_sound_route"
                record?.activeRecordingConfiguration?.isClientSilenced == true -> "call_sound_silenced"
                else -> null
            }
        }

        fun read(): ByteArray? {
            val frame = ByteArray(CALL_FRAME_BYTES)
            var filled = 0
            while (filled < frame.size) {
                val got = runCatching { record?.read(frame, filled, frame.size - filled) }.getOrNull() ?: 0
                if (got <= 0) return null
                filled += got
            }
            if (copy != null && emptyFrames >= 0) {
                if (frame.any { it.toInt() != 0 }) emptyFrames = -1
                else if (++emptyFrames >= EMPTY_FRAMES) giveUpOnCopy()
            }
            noteLoud(frame)
            val owner = ownerSays() ?: silence
            if (toOther) forOther.offer(owner)
            return sideBySide(frame, if (toAi) owner else silence)
        }

        fun write(sound: ByteArray): Boolean {
            if (hearsAi) noteLoud(sound)
            val voice = forOther.poll()?.let { mixed(sound, it) } ?: sound
            val both = sideBySide(voice, voice)
            return runCatching { track?.write(both, 0, both.size) }.getOrNull() == both.size
        }

        private fun noteLoud(sound: ByteArray) {
            if (loudness(sound) > LOUD) loudUntil = SystemClock.elapsedRealtime() + ECHO_MS
        }

        fun owner(toOther: Boolean, toAi: Boolean, hearsAi: Boolean) {
            ownerSilenced = false
            this.toOther = toOther && overApp && !listens
            this.toAi = toAi
            this.hearsAi = hearsAi
        }

        /** Never waits, so that the microphone cannot hold up the call. A microphone that fails leaves the call alone as well. */
        private fun ownerSays(): ByteArray? {
            if (!(toOther || toAi) || closed) {
                microphone?.let(::end)
                microphone = null
                said.clear()
                return null
            }
            val source = microphone ?: listenToOwner() ?: return null
            val got = runCatching { source.read(caught, 0, caught.size, AudioRecord.READ_NON_BLOCKING) }.getOrDefault(-1)
            if (got < 0) {
                noMicrophone()
                return null
            }
            said.add(caught, got)
            val voice = said.next()
            // From the loudspeaker everything would come back through the microphone, so the owner is heard in the pauses there.
            return voice.takeUnless { onLoudspeaker && SystemClock.elapsedRealtime() < loudUntil }
        }

        private fun noMicrophone() {
            toOther = false
            toAi = false
            ownerSilenced = true
        }

        /** Not the source that calls use: that one now carries the AI. */
        private fun listenToOwner(): AudioRecord? {
            val format = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(CALL_SOUND_RATE)
                .setChannelMask(AudioFormat.CHANNEL_IN_MONO).build()
            val source = runCatching {
                AudioRecord.Builder().setAudioSource(MediaRecorder.AudioSource.MIC).setAudioFormat(format)
                    .setBufferSizeInBytes(CALL_FRAME_BYTES * 4).build().apply { startRecording() }
            }.getOrNull()
            if (source?.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                source?.release()
                noMicrophone()
                return null
            }
            // Otherwise the phone or the app does this for the call itself, and must not be disturbed.
            if (overApp && !listens) runCatching { AcousticEchoCanceler.create(source.audioSessionId)?.enabled = true }
            microphone = source
            // The call may have ended in between. Then nobody else would close it.
            if (closed) {
                microphone = null
                end(source)
                return null
            }
            return source
        }

        private fun end(source: AudioRecord) {
            runCatching { source.stop() }
            source.release()
        }

        /** The voice stops first. In an app the owner's microphone and the sound of the other person come back with it. */
        fun release() {
            runCatching { owner.unlinkToDeath(this, 0) }
            track?.let { runCatching { it.pause(); it.flush() } }
            closed = true
            copy?.release() ?: record?.let(::end)
            microphone?.let(::end)
            track?.release()
        }

        override fun binderDied() = close(this)
    }

    private companion object {
        const val TAG = "AlookCallAudio"
        const val CHECK_MS = 500L
        const val ROUTE_TRIES = 15
        const val LOUD = 300.0
        const val ECHO_MS = 300L
        const val EMPTY_FRAMES = 10_000 / CALL_FRAME_MS
        /** `AudioMixingRule.RULE_MATCH_ATTRIBUTE_USAGE` */
        const val RULE_MATCH_USAGE = 1
        /** `AudioMix.ROUTE_FLAG_LOOP_BACK_RENDER` */
        const val ROUTE_COPY = 3
        val silence = ByteArray(CALL_FRAME_BYTES)
    }
}
