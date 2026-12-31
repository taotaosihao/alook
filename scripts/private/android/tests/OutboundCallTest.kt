package ai.alook.android

import kotlin.math.PI
import kotlin.math.sin
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OutboundCallTest {
    private fun voice(level: Int, hz: Int = 300) = ByteArray(CALL_FRAME_BYTES).also {
        for (i in 0 until it.size / 2) {
            val value = (level * sin(2 * PI * hz * i / CALL_SOUND_RATE)).toInt()
            it[i * 2] = value.toByte()
            it[i * 2 + 1] = (value shr 8).toByte()
        }
    }
    private val quiet = ByteArray(CALL_FRAME_BYTES)
    private fun frame(value: Int, size: Int) = ByteArray(size) { value.toByte() }

    @Test fun dialsOnlyPlainNumbers() {
        assertEquals("+493012345678", dialableNumber(" +49 (0)30 1234-5678 "))
        assertEquals("03012345678", dialableNumber("(030) 123 456 78"))
        for (wrong in listOf("", "110", "112", "911", "*#06#", "10086,1", "030123;4", "**21*0301234#", "tel:030123456", "+4930123456789012")) assertNull(wrong, dialableNumber(wrong))
    }

    @Test fun opensOnlySessionsOfThisSite() {
        assertEquals("wss://agents.gewulogic.com/api/ws/call?id=0f8fad5b-d9cb-469f-a165-70867728950e", outboundAddress("0f8fad5b-d9cb-469f-a165-70867728950e"))
        assertNull(outboundAddress("0f8fad5b-d9cb-469f-a165-70867728950e&x=1"))
        assertNull(outboundAddress(""))
    }

    @Test fun doesNotSendTheNumberToTheServer() {
        val body = OutboundTask(number = "+493012345678", goal = "问营业时间", facts = "").session("b1")
        assertFalse(body.toString().contains("12345678"))
        assertEquals("b1", body.getString("botUserId"))
        assertEquals("问营业时间", body.getJSONObject("phone").getString("goal"))
    }

    @Test fun asksTheBotWithoutTheNumber() {
        val task = OutboundTask(number = "+493012345678", goal = " 问修车 ", english = true)
        val body = task.lookup("b1", "周四有空吗")
        assertFalse(body.toString().contains("12345678"))
        assertEquals("问修车", body.getJSONObject("task").getString("goal"))
        assertEquals("en-US", body.getString("language"))
        assertEquals("周四有空吗", body.getString("question"))
        assertFalse(body.has("byOther"))
        assertTrue(task.lookup("b1", "车牌号？", byOther = true).getBoolean("byOther"))
        assertEquals(task.id, body.getString("callId"))
        assertFalse(task.id == OutboundTask().id)
    }

    @Test fun tellsTheBotWhatToDoWithoutTheNumber() {
        val task = OutboundTask(number = "+493012345678", goal = "问修车", facts = "蓝色高尔夫")
        val send = errandText(chinese = true, task, OutboundErrand("把地址发给王师傅"), "【电话3】")
        for (part in listOf("把地址发给王师傅", "问修车", "“【电话3】”", "不要付款或下单")) assertTrue(part, send.contains(part))
        val look = errandText(chinese = true, task, OutboundErrand("本人周四有空吗", look = true, byOther = true), "【电话4】")
        for (part in listOf("对方问到", "只查", "密码")) assertTrue(part, look.contains(part))
        assertFalse(look.contains("现在就办"))
        val gather = errandText(chinese = false, task, null, "【电话5】")
        for (part in listOf("蓝色高尔夫", "change nothing", "缺：")) assertTrue(part, gather.contains(part))
        for (text in listOf(send, look, gather)) assertFalse(text.contains("12345678"))
    }

    @Test fun waitsForTheMessageThatEndsAnErrand() {
        fun line(seq: Long, text: String, by: ScreenSpeaker = ScreenSpeaker.BOT) = ScreenLine(seq, by, text)
        val lines = listOf(line(1, "【电话1】上次的结果"), line(2, "做完发一条以“【电话1】”开头的消息", ScreenSpeaker.ME), line(3, "收到，我找一下"))
        assertNull(errandAnswer(lines, 2, "【电话1】"))
        assertNull(errandAnswer(lines + line(4, "【电话2】别的事"), 2, "【电话1】"))
        assertEquals("地址已经发给王师傅", errandAnswer(lines + line(4, "【电话1】：地址已经发给王师傅\n") + line(5, "还有别的吗"), 2, "【电话1】"))
        assertEquals(2_000, errandAnswer(listOf(line(4, "【电话1】" + "a".repeat(3_000))), 2, "【电话1】")!!.length)
    }

    @Test fun joinsWhatStillWaitsForATap() {
        val first = null.plusTask("把地址发给他")
        assertEquals("把地址发给他\n提醒我周四带钥匙", first.plusTask("提醒我周四带钥匙").text)
        assertEquals("提醒我周四带钥匙", first.copy(started = true).plusTask("提醒我周四带钥匙").text)
        assertFalse(first.started)
    }

    @Test fun sortsWhatTheBotGathered() {
        assertEquals(listOf("型号：高尔夫", "上次报价：300 欧") to listOf("车牌号"), gathered("- 型号：高尔夫\n\n上次报价：300 欧\n缺：车牌号"))
        assertEquals(emptyList<String>() to emptyList<String>(), gathered("无。"))
        assertEquals("车是蓝色\n型号：高尔夫" to 0, withFacts("车是蓝色 ", listOf("型号：高尔夫", "车是蓝色")))
        val (all, left) = withFacts("", listOf("a".repeat(900), "b".repeat(200), "c".repeat(50)))
        assertEquals(951, all.length)
        assertEquals(1, left)
    }

    /** What the AI does while the other person or the owner makes a sound for some frames of 40 ms. */
    private fun Courtesy.hears(frames: Int, theirs: Int = 0, owners: Int = 0, likely: Float = 1f, speaking: Boolean = true) =
        (1..frames).mapNotNull { heard(voice(theirs), if (theirs > 0) likely else 0f, voice(owners), if (owners > 0) likely else 0f, speaking)?.act }

    @Test fun lowersItsVoiceForAShortWordAndWaitsWhenSomebodyGoesOn() {
        val courtesy = Courtesy()
        assertEquals(emptyList<String>(), courtesy.hears(40, theirs = 8_000, speaking = false))
        assertEquals(emptyList<String>(), courtesy.hears(20))
        // Half a second, like two short words.
        assertEquals(listOf("softer"), courtesy.hears(12, theirs = 8_000))
        assertTrue(courtesy.softer)
        assertEquals(emptyList<String>(), courtesy.hears(20))
        assertFalse(courtesy.softer)
        assertEquals(listOf("softer", "waited"), courtesy.hears(16, theirs = 8_000))
        assertTrue(courtesy.waiting)
        courtesy.reset()
        assertFalse(courtesy.waiting)
        assertEquals(listOf("softer", "waited"), courtesy.hears(16, owners = 8_000))
    }

    @Test fun goesOnWhenNothingComesOfIt() {
        val courtesy = Courtesy()
        courtesy.hears(30, theirs = 8_000)
        assertEquals(emptyList<String>(), courtesy.hears(49))
        assertEquals(listOf("went_on"), courtesy.hears(1))
        assertEquals(listOf("softer", "waited"), courtesy.hears(16, theirs = 8_000))
        // A voice that never ends, such as a television, stops it only once.
        assertEquals(listOf("went_on"), courtesy.hears(400, theirs = 8_000))
        assertFalse(courtesy.waiting || courtesy.softer)
        courtesy.hears(1, speaking = false)
        assertEquals(listOf("softer", "waited"), courtesy.hears(16, theirs = 8_000))
    }

    @Test fun waitsUntilTheServerKnowsWhatWasMeant() {
        val courtesy = Courtesy()
        // Too short to stop for its sound, but there were words.
        courtesy.hears(8, theirs = 8_000)
        courtesy.hold()
        assertTrue(courtesy.waiting)
        assertEquals(emptyList<String>(), courtesy.hears(150))
        courtesy.goOn()
        assertFalse(courtesy.waiting)
        assertEquals(emptyList<String>(), courtesy.hears(100, theirs = 8_000))
        courtesy.hold()
        assertEquals("the server never answered", listOf("went_on"), courtesy.hears(200))
        courtesy.hold()
        courtesy.reset()
        assertEquals(listOf("softer", "waited"), courtesy.hears(16, theirs = 8_000))
    }

    @Test fun staysCalmWithNoiseMusicAndFaintVoices() {
        val courtesy = Courtesy()
        assertEquals(emptyList<String>(), courtesy.hears(50, theirs = 12_000, likely = 0.5f))
        assertEquals(emptyList<String>(), courtesy.hears(50, theirs = 400))
        courtesy.hears(500, theirs = 1_200, likely = 0f, speaking = false)
        assertEquals(emptyList<String>(), courtesy.hears(50, theirs = 1_200))
        assertEquals(listOf("softer", "waited"), courtesy.hears(16, theirs = 12_000))
    }

    @Test fun reportsACutInWithoutAnyWords() {
        val courtesy = Courtesy()
        val notes = (1..16).mapNotNull { courtesy.heard(quiet, 0f, voice(8_000), 0.987f, speaking = true) }
        val message = notes.last().message()
        assertEquals("waited owner 640 0.98", listOf("act", "by", "ms", "voice").joinToString(" ") { message.get(it).toString() })
        assertEquals(setOf("type", "act", "by", "ms", "level", "noise", "voice"), message.keys().asSequence().toSet())
    }

    @Test fun tellsAboutAVoiceAtOnceAndAgainWhileItGoesOn() {
        val mark = VoiceMark()
        // Two frames are enough, also with a gap between them.
        assertEquals(listOf(false, false, true), listOf(true, false, true).map(mark::due))
        assertEquals(5, (1..60).count { mark.due(true) })
        repeat(20) { mark.due(false) }
        assertEquals(0, (1..100).count { mark.due(false) })
        assertEquals(listOf(false, true), listOf(true, true).map(mark::due))
    }

    @Test fun noticesAShortWordThatIsNoVoiceToTheDetector() {
        fun audible(level: Int, likely: Float) = BargeIn().run {
            repeat(50) { heard(ByteArray(CALL_FRAME_BYTES), 0f, false) }
            heard(voice(level), likely, false)
            audible
        }
        assertTrue(audible(300, 0.1f))
        assertTrue(audible(60, 0.6f))
        assertFalse(audible(60, 0.1f))
        assertFalse(audible(0, 0f))
        val noisy = BargeIn()
        assertEquals(0, (1..500).count { noisy.heard(voice(250), 0.1f, false); noisy.audible })
    }

    @Test fun changesTheLoudnessWithoutAJump() {
        val steady = ByteArray(CALL_FRAME_BYTES) { if (it % 2 == 0) 0 else 0x40 }
        val softer = faded(steady, 1f, 0.4f)
        assertTrue(sampleAt(softer, 0) > 16_300)
        assertEquals(0.4 * 0x4000, sampleAt(softer, softer.size - 2), 1.0)
        assertArrayEquals(steady, faded(steady, 1f, 1f))
    }

    @Test fun cutsSpeechIntoFramesAndForgetsItAtOnce() {
        val spoken = SpokenQueue(frameBytes = 4, maxBytes = 16)
        spoken.add(frame(1, 6))
        spoken.add(frame(2, 4))
        spoken.add(frame(3, 8))
        assertArrayEquals(byteArrayOf(1, 1, 1, 1), spoken.next())
        assertArrayEquals(byteArrayOf(1, 1, 2, 2), spoken.next())
        assertFalse(spoken.isEmpty)
        assertArrayEquals(byteArrayOf(2, 2, 0, 0), spoken.next())
        assertNull(spoken.next())
        spoken.add(frame(4, 8))
        spoken.clear()
        assertTrue(spoken.isEmpty)
        assertNull(spoken.next())
        spoken.add(frame(5, 4))
        assertArrayEquals(byteArrayOf(5, 5, 5, 5), spoken.next())
    }

    @Test fun mixesTheOwnerInWithoutOverflow() {
        fun samples(vararg values: Int) = ByteArray(values.size * 2) { (values[it / 2] shr (it % 2 * 8)).toByte() }
        assertArrayEquals(samples(300, 32_767, -32_768, 7), mixed(samples(100, 30_000, -30_000, 7), samples(200, 30_000, -30_000, 0)))
    }

    @Test fun keepsTheOwnerApartFromTheOtherPerson() {
        val both = sideBySide(byteArrayOf(1, 2, 3, 4), byteArrayOf(5, 6, 7, 8))
        assertArrayEquals(byteArrayOf(1, 2, 5, 6, 3, 4, 7, 8), both)
        val (other, owner) = bothSides(both)
        assertArrayEquals(byteArrayOf(1, 2, 3, 4), other)
        assertArrayEquals(byteArrayOf(5, 6, 7, 8), owner)
    }

    @Test fun takesTheMicrophoneInWholeFramesAndNeverLagsBehind() {
        val said = RecentSound(frameBytes = 4, maxFrames = 2)
        said.add(frame(1, 8), 2)
        assertNull(said.next())
        said.add(frame(2, 8), 4)
        assertArrayEquals(byteArrayOf(1, 1, 2, 2), said.next())
        said.add(frame(3, 8), 0)
        assertNull(said.next())
        said.add(frame(4, 12), 12)
        assertArrayEquals(frame(4, 4), said.next())
        assertArrayEquals(frame(4, 4), said.next())
        assertNull(said.next())
    }

    @Test fun tellsItsOwnBeepFromAVoice() {
        assertTrue(holdsCallTone(callTone(0)))
        assertTrue(holdsCallTone(callTone(7)))
        assertTrue(holdsCallTone(voice(200, hz = 1_000)))
        assertFalse(holdsCallTone(voice(8_000, hz = 300)))
        assertFalse(holdsCallTone(quiet))
    }

    @Test fun showsAGrowingLineOnce() {
        val lines = listOf(OutboundSpeaker.AI to "请问", OutboundSpeaker.AI to "请问四点行吗？", OutboundSpeaker.THEM to "行", OutboundSpeaker.OWNER to "行，五点也行", OutboundSpeaker.AI to " ", OutboundSpeaker.AI to "好的")
            .map { (by, text) -> OutboundLine(by, text) }
            .fold(emptyList<OutboundLine>()) { all, line -> all.plusLine(line) }
        assertEquals(listOf("请问四点行吗？", "行", "行，五点也行", "好的"), lines.map { it.text })
    }

    @Test fun writesDownWhatIsCertainAndWhatIsNot() {
        val report = OutboundReport.from(JSONObject("""{"confirmed":[{"question":"四点能修吗","answer":"能","quote":"四点可以"}],"open":["最晚几点到"],"owner":[]}"""))
        val text = outboundReportText(chinese = true, OutboundTask(number = "+493012345678", goal = "问修车"), report)
        assertTrue(text.contains("- 四点能修吗：能（原话：四点可以）"))
        assertTrue(text.contains("**没有问到**\n- 最晚几点到"))
        assertTrue(text.endsWith("**等你决定**\n- 无"))
        assertFalse(text.contains("12345678"))
        val further = outboundReportText(chinese = true, OutboundTask(goal = "问修车"), report, goOn = true)
        assertTrue(further.startsWith(text))
        assertTrue(further.contains("请接着办") && further.contains("先问我"))
    }
}
