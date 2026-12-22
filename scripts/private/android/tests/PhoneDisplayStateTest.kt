package ai.alook.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PhoneDisplayStateTest {
    @Test fun confirmationPausesAutomationAndKeepsOwnerHandoff() {
        assertEquals(true, requiresPhoneOwner("com.miui.securitycenter", "com.miui.wakepath.ui.ConfirmStartActivity"))
        assertEquals(true, requiresPhoneOwner("com.android.permissioncontroller", "GrantPermissionsActivity"))
        assertEquals(false, requiresPhoneOwner("com.android.documentsui", "FilesActivity"))
        val prompt = PhoneDisplayState.Virtual(hasTask = true, confirmation = true)
        assertEquals("virtual_confirmation_required", prompt.uiRefusal(false, false))
        assertEquals("confirmation_required", prompt.connectionProblem)
        assertEquals(PhoneDisplayState.Move.TO_MAIN, prompt.handoff)
        assertEquals("display_recovering", PhoneDisplayState.Starting.connectionProblem)
        assertEquals("display_unavailable", PhoneDisplayState.Unavailable("virtual_display_lost").connectionProblem)
    }

    @Test fun unattendedUiRequiresVirtualDisplayWithoutRepeatedIsolationDrills() {
        assertNull(PhoneDisplayState.Main.uiRefusal(unattended = false, reading = false))
        assertEquals("unattended_ui_unavailable", PhoneDisplayState.Main.uiRefusal(unattended = true, reading = false))
        val virtual = PhoneDisplayState.Virtual(hasTask = true)
        assertNull(virtual.uiRefusal(unattended = true, reading = true))
        assertNull(virtual.copy(isolationVerified = true).uiRefusal(unattended = true, reading = true))
    }

    @Test fun failedVirtualDisplayDoesNotFallBackToMain() {
        val lost = PhoneDisplayState.Unavailable("virtual_display_lost")
        assertEquals("unavailable", lost.screen)
        assertEquals("virtual_display_lost", lost.uiRefusal(unattended = false, reading = true))
        assertEquals("virtual_display_starting", PhoneDisplayState.Starting.uiRefusal(unattended = false, reading = false))
    }

    @Test fun takeoverAndReturnRemainPausedUntilVerifiedAndRead() {
        val moving = PhoneDisplayState.Manual(onMain = false, move = PhoneDisplayState.Move.TO_MAIN)
        assertEquals("manual_control", moving.uiRefusal(unattended = false, reading = true))
        assertNull(moving.handoff)
        val failedReturn = PhoneDisplayState.Manual(onMain = true, error = "virtual_display_move_failed")
        assertEquals("manual_control", failedReturn.uiRefusal(unattended = false, reading = false))
        assertEquals(PhoneDisplayState.Move.TO_VIRTUAL, failedReturn.handoff)
        val returned = PhoneDisplayState.Virtual(hasTask = true, readRequired = true, isolationVerified = true)
        assertEquals("screen_read_required", returned.uiRefusal(unattended = true, reading = false))
        assertNull(returned.uiRefusal(unattended = true, reading = true))
    }
    @org.junit.Test fun sensitiveDestinationsRequireOwner() {
        org.junit.Assert.assertTrue(requiresPhoneOwner("com.android.settings", ""))
        org.junit.Assert.assertTrue(requiresPhoneOwner("com.eg.android.AlipayGphone", ""))
        org.junit.Assert.assertTrue(requiresPhoneOwner("com.tencent.mm", "WalletPayActivity"))
        org.junit.Assert.assertFalse(requiresPhoneOwner("com.android.calculator2", "Calculator"))
    }

}
