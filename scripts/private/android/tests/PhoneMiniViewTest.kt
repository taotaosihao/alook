package ai.alook.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneMiniViewTest {
    @Test fun theWindowComesWithWorkAndLeavesAfterIt() {
        val task = PhoneDisplayState.Virtual(hasTask = true)
        assertTrue(miniWanted(task, reviewing = false, idleMs = 0))
        assertFalse(miniWanted(task, reviewing = false, idleMs = MINI_IDLE_MS))
        assertTrue(miniWanted(task, reviewing = true, idleMs = MINI_IDLE_MS))
        assertTrue(miniWanted(task.copy(confirmation = true), reviewing = false, idleMs = MINI_IDLE_MS))
        assertFalse(miniWanted(PhoneDisplayState.Virtual(), reviewing = false, idleMs = 0))
        assertFalse(miniWanted(PhoneDisplayState.Main, reviewing = true, idleMs = 0))
        // Taken over, it stays as the way to give the screen back.
        assertTrue(miniWanted(PhoneDisplayState.Manual(onMain = true), reviewing = false, idleMs = Long.MAX_VALUE))
        assertFalse(miniWanted(PhoneDisplayState.Manual(onMain = true, error = "virtual_display_lost"), reviewing = false, idleMs = 0))
    }

    @Test fun aRequestComesBeforeTakingOver() {
        val task = PhoneDisplayState.Virtual(hasTask = true)
        assertEquals(PhoneNext.REVIEW, PhoneNext.of(task, reviewing = true))
        assertEquals(PhoneNext.TAKE_OVER, PhoneNext.of(task, reviewing = false))
        assertEquals(PhoneNext.GIVE_BACK, PhoneNext.of(PhoneDisplayState.Manual(onMain = true), reviewing = false))
        assertNull(PhoneNext.of(PhoneDisplayState.Virtual(), reviewing = false))
    }
}
