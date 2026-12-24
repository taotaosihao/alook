package ai.alook.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PhoneConfirmationTest {
    @Test fun saysWhyARequestCannotBeShown() {
        assertNull(MissedConfirmation.before(locked = false, notifications = true, pending = false))
        assertEquals("confirmation_phone_locked", MissedConfirmation.before(locked = true, notifications = false, pending = true))
        assertEquals("confirmation_notifications_off", MissedConfirmation.before(locked = false, notifications = false, pending = false))
        assertEquals("confirmation_busy", MissedConfirmation.before(locked = false, notifications = true, pending = true))
    }

    @Test fun keepsARefusalApartFromNoAnswer() {
        assertNull(MissedConfirmation.after(true, locked = false, connected = true))
        assertNull(MissedConfirmation.after(false, locked = false, connected = true))
        assertEquals("confirmation_timed_out", MissedConfirmation.after(null, locked = false, connected = true))
        assertEquals("confirmation_phone_locked", MissedConfirmation.after(true, locked = true, connected = true))
        assertEquals("control_stopped", MissedConfirmation.after(false, locked = false, connected = false))
    }

    @Test fun rejectsIncompleteTestCoordinates() {
        assertEquals(listOf(1f, 2f), debugPoints(listOf("1", "2"), 2))
        for (parts in listOf(listOf("1"), listOf("1", "x"), listOf("1", "NaN"), listOf("-1", "2"), listOf("1", "2", "3")))
            assertNull(debugPoints(parts, 2))
    }
}
