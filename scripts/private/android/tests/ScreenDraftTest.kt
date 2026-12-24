package ai.alook.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ScreenDraftTest {
    private val first = ScreenDraft().receive("first page", "screen-1.jpg", "Browser")

    @Test fun aNewCaptureReplacesAnUntouchedDraft() {
        assertFalse(first.edited)
        assertEquals(ScreenDraft("second page", "second page", null, "Mail"), first.receive("second page", null, "Mail"))
    }

    @Test fun aNewCaptureKeepsWhatTheUserWrote() {
        val edited = first.copy(text = "my question")
        val next = edited.receive("second page", "screen-2.jpg", "Mail")
        assertEquals("my question\n\nsecond page", next.text)
        assertEquals("screen-2.jpg", next.image)
        assertTrue(next.edited)
        assertEquals("screen-1.jpg", edited.receive("second page", null, "Mail").image)
    }

    @Test fun anEmptyCaptureChangesNothing() {
        assertEquals(first, first.receive(" ", null, "Mail"))
    }

    @Test fun saysWhenARequestedScreenshotIsMissing() {
        assertNull(captureProblem(null, 34))
        assertNull(captureProblem(ScreenCapture("Browser", "text", null, false), 34))
        assertEquals(ScreenCaptureProblem.NO_IMAGE, captureProblem(ScreenCapture("Browser", "text", null, true), 34))
        assertEquals(ScreenCaptureProblem.NEEDS_ANDROID_14, captureProblem(ScreenCapture("Browser", "text", null, true), 33))
        assertEquals(ScreenCaptureProblem.UNREADABLE, captureProblem(ScreenCapture("Browser", "", null, false), 34))
    }

    @Test fun onlyAcceptsItsOwnImageFiles() {
        assertEquals("screen-1.jpg", screenImageName("screen-1.jpg"))
        assertNull(screenImageName("screen-/../../secret.jpg"))
        assertNull(screenImageName("other.jpg"))
    }
}
