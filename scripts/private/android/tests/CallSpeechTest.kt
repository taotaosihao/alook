package ai.alook.android

import android.speech.SpeechRecognizer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CallSpeechTest {
    @Test fun acceptsOnlyKnownRequestsWithBoundedText() {
        assertEquals(CallSpeechRequest.Listen("zh-CN"), callSpeechRequest("listen", "zh-CN"))
        assertEquals(CallSpeechRequest.Speak(3, "你好", "zh-CN"), callSpeechRequest("speak", "zh-CN", "你好", 3))
        assertEquals(CallSpeechRequest.End, callSpeechRequest("end"))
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
}
