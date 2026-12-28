package ai.alook.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ScreenDraftTest {
    private val mail = ScreenContext(app = "Mail", text = "second page")
    private val typed = ScreenDraft("my question", ScreenContext(app = "Browser", text = "first page"), "screen-1.jpg")

    @Test fun aNewCaptureReplacesTheOldPageButNeverTheTypedText() {
        assertEquals(ScreenDraft("my question", mail, null), typed.receive(mail, null))
        assertEquals(typed, typed.receive(null, null))
    }

    @Test fun needsTextOrAnAttachedPage() {
        assertTrue(ScreenDraft(context = mail).sendable(attach = true))
        assertFalse(ScreenDraft(context = mail).sendable(attach = false))
        assertFalse(ScreenDraft(context = ScreenContext(app = "Game")).sendable(attach = true))
        assertTrue(ScreenDraft(image = "screen-1.jpg").sendable(attach = true))
        assertTrue(ScreenDraft("hi").sendable(attach = false))
    }

    @Test fun onlyAcceptsItsOwnImageFiles() {
        assertEquals("screen-1.jpg", screenImageName("screen-1.jpg"))
        assertNull(screenImageName("screen-/../../secret.jpg"))
        assertNull(screenImageName("other.jpg"))
    }

    @Test fun asksOftenWhileWaitingAndBacksOffWhenOffline() {
        assertEquals(2_500L, pollDelay(awaitingReply = true, failures = 0))
        assertEquals(10_000L, pollDelay(awaitingReply = false, failures = 0))
        assertEquals(5_000L, pollDelay(awaitingReply = true, failures = 1))
        assertEquals(30_000L, pollDelay(awaitingReply = true, failures = 50))
    }
}
