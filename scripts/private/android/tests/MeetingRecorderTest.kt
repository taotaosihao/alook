package ai.alook.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MeetingRecorderTest {
    private val address = "wss://agents.gewulogic.com/api/ws/meeting?id=m1&key=k"
    private fun frame(value: Int) = byteArrayOf(value.toByte())
    private fun MeetingSoundTail.Rest.values() = frames.map { it.single().toInt() }

    @Test fun sendsSoundOnlyToTheMeetingServiceOfThisSite() {
        assertTrue(admitsMeetingAddress(address))
        assertFalse(admitsMeetingAddress("ws://agents.gewulogic.com/api/ws/meeting"))
        assertFalse(admitsMeetingAddress("wss://agents.gewulogic.com.example.com/api/ws/meeting"))
        assertFalse(admitsMeetingAddress("wss://agents.gewulogic.com@example.com/api/ws/meeting"))
        assertFalse(admitsMeetingAddress("wss://agents.gewulogic.com:444/api/ws/meeting"))
        assertFalse(admitsMeetingAddress("wss://agents.gewulogic.com/api/ws/meeting/../call"))
        assertFalse(admitsMeetingAddress("not an address"))
    }

    @Test fun acceptsOnlyKnownRequests() {
        assertEquals(MeetingRecorderRequest.Start(MeetingToRecord("m1", address, "周会")), meetingRecorderRequest("start", "m1", address, "周会"))
        assertEquals(MeetingRecorderRequest.Stop, meetingRecorderRequest("stop"))
        assertEquals(MeetingRecorderRequest.State, meetingRecorderRequest("state"))
        assertNull(meetingRecorderRequest("start", "", address))
        assertNull(meetingRecorderRequest("start", "m1", "https://example.com"))
        assertNull(meetingRecorderRequest("listen"))
    }

    @Test fun sendsAgainWhatTheServerHadNotSettled() {
        val tail = MeetingSoundTail(frameMs = 80, keptMs = 800)
        (1..3).forEach { tail.add(frame(it)) }
        val first = tail.from(5_000)
        assertNull(first.lostUntil)
        assertEquals(listOf(1, 2, 3), first.values())
        tail.settle(5_080)
        tail.add(frame(4))
        val again = tail.from(5_160)
        assertNull(again.lostUntil)
        assertEquals(listOf(3, 4), again.values())
    }

    @Test fun saysWhatIsLostWhenTheConnectionWasAwayForTooLong() {
        val tail = MeetingSoundTail(frameMs = 80, keptMs = 240)
        tail.from(0)
        (1..5).forEach { tail.add(frame(it)) }
        val rest = tail.from(0)
        assertEquals(160L, rest.lostUntil)
        assertEquals(listOf(3, 4, 5), rest.values())
    }
}
