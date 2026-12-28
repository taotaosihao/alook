package ai.alook.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhonePreviewTest {
    @Test fun onlyTheGrantedOwnerDeviceAndConnectionSeeThePicture() {
        val gate = PreviewGrant()
        val connection = Any()
        assertFalse(gate.allows("owner", "phone", connection))
        gate.enable("owner", "phone", connection)
        assertTrue(gate.allows("owner", "phone", connection))
        assertFalse(gate.allows("owner", "phone", null))
        assertFalse(gate.allows("owner", "phone", Any()))
        assertFalse(gate.allows("other", "phone", connection))
        assertFalse(gate.allows("owner", "other", connection))
        gate.revoke()
        assertFalse(gate.allows("owner", "phone", connection))
    }

    @Test fun onlyAnOpenAppOnTheVirtualDisplayIsShown() {
        val task = PhoneDisplayState.Virtual(hasTask = true)
        assertNull(previewNotice(task, locked = false))
        assertEquals("locked", previewNotice(task, locked = true))
        assertEquals("owner_required", previewNotice(task.copy(confirmation = true), locked = false))
        assertEquals("idle", previewNotice(PhoneDisplayState.Virtual(), locked = false))
        assertEquals("starting", previewNotice(PhoneDisplayState.Starting, locked = false))
        assertEquals("moving", previewNotice(PhoneDisplayState.Manual(onMain = false, move = PhoneDisplayState.Move.TO_MAIN), locked = false))
        assertEquals("manual", previewNotice(PhoneDisplayState.Manual(onMain = true), locked = false))
        assertEquals("lost", previewNotice(PhoneDisplayState.Manual(onMain = true, error = "virtual_display_lost"), locked = false))
        for (state in listOf(PhoneDisplayState.Main, PhoneDisplayState.Off, PhoneDisplayState.Unavailable("virtual_display_lost"))) {
            assertEquals("lost", previewNotice(state, locked = false))
        }
    }
}
