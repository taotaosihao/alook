package ai.alook.android

import android.Manifest
import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.webkit.WebView
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import java.util.Locale
import org.json.JSONObject

private const val CALL_SPEECH = "alookCallSpeech"
private const val MAX_SPOKEN_CHARS = 600
private const val MAX_QUICK_FAILURES = 5

internal sealed interface CallSpeechRequest {
    data class Listen(val language: String) : CallSpeechRequest
    data class Speak(val id: Int, val text: String, val language: String) : CallSpeechRequest
    data class MediaVolume(val enabled: Boolean) : CallSpeechRequest
    data object Pause : CallSpeechRequest
    data object Hush : CallSpeechRequest
    data object End : CallSpeechRequest
}

internal fun callVolumeStream(mediaVolume: Boolean): Int =
    if (mediaVolume) AudioManager.STREAM_MUSIC else AudioManager.USE_DEFAULT_STREAM_TYPE

internal fun bundledCallRecognizer(flags: Int, sourceDir: String): Boolean =
    flags and (ApplicationInfo.FLAG_SYSTEM or ApplicationInfo.FLAG_UPDATED_SYSTEM_APP) != 0 ||
        sourceDir.startsWith("/product/")

private val callLanguages = setOf("zh-CN", "en-US")

private fun parseCallSpeech(message: String): CallSpeechRequest? {
    val value = runCatching { JSONObject(message) }.getOrNull() ?: return null
    val on = value.opt("on") as? Boolean
    return callSpeechRequest(value.optString("type"), value.optString("lang"), value.optString("text"), value.optInt("id"), on)
}

internal fun callSpeechRequest(type: String, language: String = "", text: String = "", id: Int = 0, on: Boolean? = null): CallSpeechRequest? =
    when (type) {
        "listen" -> if (language in callLanguages) CallSpeechRequest.Listen(language) else null
        "speak" -> if (language in callLanguages && text.isNotBlank() && text.length <= MAX_SPOKEN_CHARS) {
            CallSpeechRequest.Speak(id, text, language)
        } else null
        "media-volume" -> on?.let(CallSpeechRequest::MediaVolume)
        "pause" -> CallSpeechRequest.Pause
        "hush" -> CallSpeechRequest.Hush
        "end" -> CallSpeechRequest.End
        else -> null
    }

/** Ends of a normal pause in speech. Listening carries on after these. */
internal fun continuesListening(error: Int): Boolean =
    error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT ||
        error == SpeechRecognizer.ERROR_CLIENT || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY

/** Android WebView has no speech recognition or synthesis, so a call page uses the phone's own engines. */
internal class CallSpeech private constructor(private val activity: WryActivity, private val webView: WebView) : DefaultLifecycleObserver {
    private val main = Handler(Looper.getMainLooper())
    private var page: JavaScriptReplyProxy? = null
    private var recognizer: SpeechRecognizer? = null
    private var voice: TextToSpeech? = null
    private var voiceReady = false
    private var waitingSpeech: CallSpeechRequest.Speak? = null
    private var language: String? = null
    private var asking = false
    private var startedAt = 0L
    private var quickFailures = 0
    private var mediaVolume = false
    private val restart = Runnable { language?.let(::listen) }

    internal fun resetMediaVolume() = setMediaVolume(false)

    private fun setMediaVolume(enabled: Boolean) {
        if (mediaVolume == enabled) return
        mediaVolume = enabled
        activity.volumeControlStream = callVolumeStream(enabled)
    }

    private fun send(type: String, fill: JSONObject.() -> Unit = {}) {
        runCatching { page?.postMessage(JSONObject().put("type", type).apply(fill).toString()) }
    }

    private fun handle(request: CallSpeechRequest) = when (request) {
        is CallSpeechRequest.Listen -> {
            quickFailures = 0
            requestListening(request.language)
        }
        is CallSpeechRequest.Speak -> speak(request)
        is CallSpeechRequest.MediaVolume -> setMediaVolume(request.enabled)
        CallSpeechRequest.Pause -> pause()
        CallSpeechRequest.Hush -> { waitingSpeech = null; voice?.stop(); Unit }
        CallSpeechRequest.End -> end()
    }

    private fun requestListening(target: String) {
        language = target
        if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            listen(target)
            return
        }
        if (asking) return
        asking = true
        val asker = page
        activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO)) { granted ->
            asking = false
            if (page !== asker || language == null) return@requestPermissions
            if (granted == true) language?.let(::listen) else {
                language = null
                send("error") { put("code", "denied") }
            }
        }
    }

    private fun createRecognizer(): SpeechRecognizer? {
        val selected = Settings.Secure.getString(activity.contentResolver, "voice_recognition_service")
        if (!selected.isNullOrBlank()) return SpeechRecognizer.createSpeechRecognizer(activity)
        if (Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(activity)) {
            return SpeechRecognizer.createOnDeviceSpeechRecognizer(activity)
        }
        val service = activity.packageManager.queryIntentServices(
            Intent(RecognitionService.SERVICE_INTERFACE), PackageManager.MATCH_DEFAULT_ONLY,
        ).mapNotNull { it.serviceInfo }.singleOrNull {
            it.exported && bundledCallRecognizer(it.applicationInfo.flags, it.applicationInfo.sourceDir)
        } ?: return null
        return SpeechRecognizer.createSpeechRecognizer(activity, ComponentName(service.packageName, service.name))
    }

    private fun listen(target: String) {
        main.removeCallbacks(restart)
        val active = recognizer ?: runCatching { createRecognizer() }.getOrNull()?.also {
            it.setRecognitionListener(listener)
            recognizer = it
        }
        if (active == null) {
            language = null
            send("error") { put("code", "unavailable") }
            return
        }
        startedAt = SystemClock.elapsedRealtime()
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, target)
            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        try {
            active.startListening(intent)
        } catch (error: RuntimeException) {
            language = null
            active.destroy()
            recognizer = null
            send("error") { put("code", if (error is SecurityException) "denied" else "unavailable") }
        }
    }

    private fun pause() {
        language = null
        main.removeCallbacks(restart)
        recognizer?.cancel()
    }

    private val listener = object : RecognitionListener {
        private fun text(results: Bundle?) =
            results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()

        override fun onReadyForSpeech(params: Bundle?) { if (language != null) send("listening") }
        override fun onBeginningOfSpeech() = Unit
        override fun onRmsChanged(rms: Float) = Unit
        override fun onBufferReceived(buffer: ByteArray?) = Unit
        override fun onEndOfSpeech() = Unit
        override fun onEvent(event: Int, params: Bundle?) = Unit

        override fun onPartialResults(results: Bundle?) {
            if (language != null) text(results).takeIf { it.isNotBlank() }?.let { send("partial") { put("text", it) } }
        }

        override fun onResults(results: Bundle?) {
            if (language == null) return
            quickFailures = 0
            text(results).takeIf { it.isNotBlank() }?.let { send("final") { put("text", it) } }
            main.postDelayed(restart, 120)
        }

        override fun onError(error: Int) {
            if (language == null) return
            val quick = SystemClock.elapsedRealtime() - startedAt < 1000
            quickFailures = if (quick) quickFailures + 1 else 0
            if (continuesListening(error) && quickFailures < MAX_QUICK_FAILURES) {
                main.postDelayed(restart, if (quick) 600 else 120)
                return
            }
            pause()
            send("error") {
                put("code", when (error) {
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "denied"
                    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT, SpeechRecognizer.ERROR_SERVER -> "network"
                    else -> "unavailable"
                })
            }
        }
    }

    private fun speak(request: CallSpeechRequest.Speak) {
        val engine = voice
        if (engine == null) {
            waitingSpeech = request
            voice = TextToSpeech(activity) { status -> main.post { onVoiceStarted(status) } }
            return
        }
        if (!voiceReady) {
            waitingSpeech = request
            return
        }
        val locale = Locale.forLanguageTag(request.language)
        if (engine.isLanguageAvailable(locale) >= TextToSpeech.LANG_AVAILABLE) engine.language = locale
        if (engine.speak(request.text, TextToSpeech.QUEUE_FLUSH, null, request.id.toString()) != TextToSpeech.SUCCESS) spoken(request.id, false)
    }

    private fun onVoiceStarted(status: Int) {
        val engine = voice ?: return
        val waiting = waitingSpeech
        waitingSpeech = null
        if (status != TextToSpeech.SUCCESS) {
            engine.shutdown()
            voice = null
            waiting?.let { spoken(it.id, false) }
            return
        }
        voiceReady = true
        engine.setAudioAttributes(
            AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build(),
        )
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String) = Unit
            override fun onDone(id: String) { main.post { spoken(id.toInt(), true) } }
            override fun onStop(id: String, interrupted: Boolean) { main.post { spoken(id.toInt(), true) } }
            @Deprecated("Replaced by the error code variant")
            override fun onError(id: String) { main.post { spoken(id.toInt(), false) } }
        })
        waiting?.let(::speak)
    }

    private fun spoken(id: Int, ok: Boolean) = send("spoken") { put("id", id).put("ok", ok) }

    private fun end() {
        setMediaVolume(false)
        pause()
        recognizer?.destroy()
        recognizer = null
        waitingSpeech = null
        voiceReady = false
        voice?.shutdown()
        voice = null
    }

    /** The microphone is not available in the background, so a call pauses until the page resumes it. */
    override fun onStop(owner: LifecycleOwner) {
        if (recognizer == null && voice == null && language == null) return
        end()
        send("stopped")
    }

    fun close() {
        end()
        page = null
        activity.lifecycle.removeObserver(this)
        WebViewCompat.removeWebMessageListener(webView, CALL_SPEECH)
    }

    companion object {
        /** The caller has checked that the WebView supports message listeners. */
        fun attach(activity: Activity, webView: WebView): CallSpeech? {
            if (activity !is WryActivity) return null
            val speech = CallSpeech(activity, webView)
            WebViewCompat.addWebMessageListener(webView, CALL_SPEECH, setOf(PHONE_TOOLS_ORIGIN)) { view, message, origin, mainFrame, reply ->
                if (view !== webView || !mainFrame || origin.toString() != PHONE_TOOLS_ORIGIN ||
                    message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
                val request = parseCallSpeech(message.data.orEmpty()) ?: return@addWebMessageListener
                speech.page = reply
                speech.handle(request)
            }
            activity.lifecycle.addObserver(speech)
            return speech
        }
    }
}
