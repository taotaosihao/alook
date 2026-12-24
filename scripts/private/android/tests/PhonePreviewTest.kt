package ai.alook.android

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PhonePreviewTest {
    @Test fun onlyGrantedVirtualTaskIsVisible() {
        val gate = PreviewGrant()
        val connection = Any()
        val task = PhoneDisplayState.Virtual(hasTask = true)
        fun allowed(state: PhoneDisplayState) = gate.allows("owner", "phone", state, connection)
        assertFalse(allowed(task))
        gate.enable("owner", "phone", connection)
        assertTrue(allowed(task))
        assertFalse(gate.allows("owner", "phone", task, null))
        assertFalse(gate.allows("owner", "phone", task, Any()))
        assertFalse(gate.allows("other", "phone", task, connection))
        assertFalse(gate.allows("owner", "other", task, connection))
        assertFalse(allowed(task.copy(confirmation = true)))
        assertFalse(allowed(task.copy(hasTask = false)))
        assertFalse(allowed(PhoneDisplayState.Main))
        assertFalse(allowed(PhoneDisplayState.Manual(true)))
        gate.revoke()
        assertFalse(allowed(task))
    }
}
