package ai.alook.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MainToolsTest {
    @Test fun admitsOnlyThePrivateCommunityMainFrame() {
        assertTrue(admitsPhoneToolsMessage(true, PHONE_TOOLS_ORIGIN, "$PHONE_TOOLS_ORIGIN/c"))
        assertTrue(admitsPhoneToolsMessage(true, PHONE_TOOLS_ORIGIN, "$PHONE_TOOLS_ORIGIN/c/me/machines?tab=device"))
        assertFalse(admitsPhoneToolsMessage(false, PHONE_TOOLS_ORIGIN, "$PHONE_TOOLS_ORIGIN/c"))
        assertFalse(admitsPhoneToolsMessage(true, "https://alook.ai", "$PHONE_TOOLS_ORIGIN/c"))
        assertFalse(admitsPhoneToolsMessage(true, PHONE_TOOLS_ORIGIN, null))
        listOf(
            "https://alook.ai/c",
            "https://agents.gewulogic.com.example.test/c",
            "http://agents.gewulogic.com/c",
            "https://agents.gewulogic.com:8443/c",
            "https://name@agents.gewulogic.com/c",
            "$PHONE_TOOLS_ORIGIN/sign-in?redirect=/c",
            "$PHONE_TOOLS_ORIGIN/capture",
            "$PHONE_TOOLS_ORIGIN/c/../sign-in",
        ).forEach { assertFalse(it, admitsPhoneToolsMessage(true, PHONE_TOOLS_ORIGIN, it)) }
    }

    @Test fun acceptsOnlyFixedPhoneTools() {
        assertEquals(PhoneTool.FILES, PhoneTool.fromAction("files"))
        assertEquals(PhoneTool.CONTROL, PhoneTool.fromAction("control"))
        assertEquals(PhoneTool.DESKTOP, PhoneTool.fromAction("desktop"))
        assertEquals(PhoneTool.UPDATES, PhoneTool.fromAction("updates"))
        assertNull(PhoneTool.fromAction(null))
        assertNull(PhoneTool.fromAction("control\n"))
        assertNull(PhoneTool.fromAction("grant-permission"))
        assertNull(PhoneTool.fromAction("start-control"))
        assertNull(PhoneTool.fromAction("https://agents.gewulogic.com/c/me/machines"))
    }

    @Test fun opensToDosInsideSchedule() {
        assertEquals("/c/me/schedule?tab=tasks", PhoneToolWebPage.TASKS.path)
    }
}
