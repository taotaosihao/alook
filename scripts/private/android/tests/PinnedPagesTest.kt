package ai.alook.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class PinnedPagesTest {
    private val a = PinnedPage(null, "A", "https://a.test/")
    private val b = PinnedPage(null, "B", "https://b.test/")
    private val c = PinnedPage(null, "C", "https://c.test/")

    @Test fun uploadsOnlyPagesTheAccountDoesNotHave() {
        val saved = mutableListOf<PinnedPage>()
        val result = importPins(listOf(a, b), setOf(b.url)) { saved += it; null }
        assertEquals(listOf(a), saved)
        assertTrue(result.remaining.isEmpty())
        assertFalse(result.full)
    }

    @Test fun keepsTheRestOnThePhoneWhenTheAccountIsFull() {
        var calls = 0
        val result = importPins(listOf(a, b, c), setOf(c.url)) { calls++; 409 }
        assertEquals(1, calls)
        assertEquals(listOf(a, b), result.remaining)
        assertTrue(result.full)
    }

    @Test fun keepsAPageTheServerRejectsAndContinues() {
        val result = importPins(listOf(a, b), emptySet()) { if (it == a) 400 else null }
        assertEquals(listOf(a), result.remaining)
        assertFalse(result.full)
    }

    @Test fun losesNothingWhenTheNetworkFails() {
        assertThrows(IOException::class.java) { importPins(listOf(a), emptySet()) { throw IOException() } }
    }
}
