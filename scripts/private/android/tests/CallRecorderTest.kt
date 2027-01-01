package ai.alook.android

import java.util.Date
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CallRecorderTest {
    private val frame = CALL_FRAME_BYTES / 2

    @Test fun keepsSoundInStepWithTheClock() {
        val clock = TapeClock()
        fun piece(endMs: Long) = clock.missing(endMs * 1_000, frame).also { clock.add(it + frame) }
        assertEquals(0, piece(40))
        // A little late is no gap.
        assertEquals(0, piece(200))
        assertEquals(0, piece(240))
        // Three seconds without the line.
        val gap = piece(3_240)
        assertEquals(3_240_000L, clock.us)
        assertTrue(gap > 2 * CALL_SOUND_RATE)
        // Afterwards it goes on as before, and never goes back.
        assertEquals(0, piece(3_280))
        assertEquals(0, piece(3_281))
        assertEquals(3_320_000L, clock.us)
    }

    @Test fun makesTheScreenSmallerAndKeepsItsShape() {
        for ((width, height) in listOf(1_080 to 2_400, 2_400 to 1_080, 1_440 to 3_120, 540 to 1_200)) {
            val (w, h) = tapeSize(width, height)
            assertTrue(maxOf(w, h) <= 1_600 && w % 16 == 0 && h % 16 == 0)
            assertEquals(width.toFloat() / height, w.toFloat() / h, 0.04f)
        }
        assertEquals(720 to 1_600, tapeSize(1_080, 2_400))
    }

    @Test fun namesTheFileAfterTheAppAndTheTime() {
        val name = tapeName("A/B: \"通话\"", Date(0))
        assertTrue(name, name.matches(Regex("A B {3}通话 19(69|70)-[0-9-]+ [0-9-]+")))
        assertTrue(tapeName("", Date(0)).startsWith("Alook 19"))
        assertEquals("03:12", tapeTime(192))
        assertEquals("1:02:03", tapeTime(3_723))
    }

    @Test fun asksForTheRecordingToo() {
        val task = OutboundTask(goal = "问修车")
        for (one in listOf(task, task.copy(listen = true), task.copy(listen = true, look = true))) for (english in listOf(true, false)) {
            val asks = CallTape.entries.map { one.copy(english = english, tape = it).consent }
            assertEquals(3, asks.toSet().size)
            val word = if (english) "record" else "录音"
            assertFalse(asks[0].contains(word))
            for (ask in asks.drop(1)) assertTrue(ask, ask.contains(word) && (english || ask.endsWith("，可以吗？")))
        }
        // Later on the AI may talk. What was agreed on stays the same.
        assertEquals(CallTape.SOUND, task.copy(listen = true, tape = CallTape.SOUND).speaking("改到周五", emptyList()).tape)
        assertFalse(task.copy(tape = CallTape.SCREEN).session("b1").toString().contains("screen"))
    }
}
