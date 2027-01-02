package ai.alook.android

import android.content.pm.ApplicationInfo
import android.media.AudioManager
import android.speech.SpeechRecognizer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CallSpeechTest {
    @Test fun missingDefaultOnlyPermitsPreinstalledRecognitionServices() {
        assertTrue(bundledCallRecognizer(ApplicationInfo.FLAG_SYSTEM, "/system/app/Voice.apk"))
        assertTrue(bundledCallRecognizer(ApplicationInfo.FLAG_UPDATED_SYSTEM_APP, "/data/app/Voice.apk"))
        assertTrue(bundledCallRecognizer(0, "/product/data-app/Voice/Voice.apk"))
        assertFalse(bundledCallRecognizer(0, "/data/app/Voice.apk"))
        assertFalse(bundledCallRecognizer(0, "/product-copy/Voice.apk"))
    }

    @Test fun acceptsOnlyKnownRequestsWithBoundedText() {
        assertEquals(CallSpeechRequest.Listen("zh-CN"), callSpeechRequest("listen", "zh-CN"))
        assertEquals(CallSpeechRequest.Speak(3, "你好", "zh-CN"), callSpeechRequest("speak", "zh-CN", "你好", 3))
        assertEquals(CallSpeechRequest.End, callSpeechRequest("end"))
        assertEquals(CallSpeechRequest.MediaVolume(true), callSpeechRequest("media-volume", on = true))
        assertEquals(CallSpeechRequest.MediaVolume(false), callSpeechRequest("media-volume", on = false))
        assertNull(callSpeechRequest("media-volume"))
        assertNull(callSpeechRequest("record"))
        assertNull(callSpeechRequest("listen", "xx"))
        assertNull(callSpeechRequest("speak", "zh-CN", " ", 1))
        assertNull(callSpeechRequest("speak", "en-US", "a".repeat(601), 1))
    }

    @Test fun keepsListeningAfterSilenceButNotAfterRefusalOrNetworkFailure() {
        assertTrue(continuesListening(SpeechRecognizer.ERROR_NO_MATCH))
        assertTrue(continuesListening(SpeechRecognizer.ERROR_SPEECH_TIMEOUT))
        assertFalse(continuesListening(SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS))
        assertFalse(continuesListening(SpeechRecognizer.ERROR_NETWORK))
    }

    @Test fun mapsLiveCallMediaVolumeToMusicStreamAndDefaultOtherwise() {
        assertEquals(AudioManager.STREAM_MUSIC, callVolumeStream(true))
        assertEquals(AudioManager.USE_DEFAULT_STREAM_TYPE, callVolumeStream(false))
    }
}
