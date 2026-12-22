package ai.alook.android

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class VirtualInputTest {
    @Test fun activatesAndWritesOnlyAfterVerifyingTheOriginalValue() = runBlocking {
        val calls = mutableListOf<String>()
        val ok = retryVirtualText("查", "查航班", { calls.add("read"); "查" }, { calls.add("tap") }) {
            calls.add("write")
            true
        }
        assertTrue(ok)
        assertEquals(listOf("read", "tap", "read", "write"), calls)
    }

    @Test fun lateUpdateDoesNotCauseDuplicateInput() = runBlocking {
        var value = ""
        assertTrue(retryVirtualText("", "航班", { value }, { value = "航班" }) { error("duplicate write") })
        assertTrue(retryVirtualText("", "航班", { value }, { error("extra tap") }) { error("duplicate write") })
    }

    @Test fun partialUpdateOrLossOfFocusStopsBeforeWriting() {
        for (partial in listOf(true, false)) {
            var tapped = false
            var wrote = false
            assertThrows(IllegalStateException::class.java) {
                runBlocking {
                    retryVirtualText("", "航班", {
                        if (!tapped) "" else if (partial) "航" else error("Input field unavailable")
                    }, { tapped = true }) { wrote = true; true }
                }
            }
            assertTrue(tapped)
            assertFalse(wrote)
        }
    }

    @Test fun unchangedAfterRetryIsNotReportedAsSuccess() = runBlocking {
        assertFalse(retryVirtualText("", "航班", { "" }, {}) { false })
    }
}
