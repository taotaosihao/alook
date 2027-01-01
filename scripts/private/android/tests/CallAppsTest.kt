package ai.alook.android

import android.media.AudioManager
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class CallAppsTest {
    private val whatsapp = CallApp("com.whatsapp", english = true, goal = "看型号", rules = "超过 100 欧先问我")
    private val wechat = CallApp("com.tencent.mm")

    @Test fun keepsWhatTheOwnerChose() {
        val apps = listOf(whatsapp, CallApp("com.android.contacts", on = false, talks = true, looks = false, facts = "车是蓝色", tape = CallTape.SCREEN))
        assertEquals(apps, CallApps.read(CallApps.write(apps)))
    }

    @Test fun listensWithoutAGoalButDoesNotTalkWithoutOne() {
        val listens = wechat.task()
        assertTrue(listens.listen && listens.look && listens.goal.isNotBlank())
        val talks = wechat.copy(talks = true).task()
        assertFalse(talks.listen || talks.look)
        assertEquals("", talks.goal)
        assertEquals("超过 100 欧先问我", whatsapp.task().rules)
    }

    @Test fun changesOnlyWhatIsNamed() {
        assertEquals(whatsapp.copy(english = false), whatsapp.changed(JSONObject("""{"language":"zh"}""")))
        assertEquals(whatsapp.copy(talks = true, looks = false), whatsapp.changed(JSONObject("""{"mode":"talk","look":false}""")))
        assertEquals(whatsapp.copy(tape = CallTape.SOUND), whatsapp.changed(JSONObject("""{"record":"sound"}""")))
        assertEquals(CallTape.SCREEN, whatsapp.copy(tape = CallTape.SCREEN).changed(JSONObject("""{"language":"zh"}""")).task().tape)
        for (wrong in listOf("""{"mode":"hang up"}""", """{"language":"de"}""", """{"record":"always"}""", """{"goal":"${"a".repeat(1_001)}"}"""))
            assertThrows(IllegalArgumentException::class.java) { whatsapp.changed(JSONObject(wrong)) }
    }

    @Test fun offersTheAiOnlyDuringACall() {
        val phone = "com.android.contacts"
        assertEquals("com.whatsapp", callAppInFront("com.whatsapp", AudioManager.MODE_IN_COMMUNICATION, phone))
        for (mode in listOf(AudioManager.MODE_NORMAL, AudioManager.MODE_RINGTONE)) assertNull(callAppInFront("com.whatsapp", mode, phone))
        assertEquals(phone, callAppInFront("com.android.incallui", AudioManager.MODE_IN_CALL, phone))
        assertNull(callAppInFront("com.whatsapp", AudioManager.MODE_IN_CALL, phone))
        assertNull(callAppInFront(null, AudioManager.MODE_IN_COMMUNICATION, phone))
    }

    private fun line(seq: Long, text: String, by: ScreenSpeaker = ScreenSpeaker.BOT) = ScreenLine(seq, by, text)

    @Test fun takesProposalsFromTheBotAndNothingElse() {
        val current = listOf(whatsapp, wechat)
        val mark = "【电话7】"
        val first = line(3, "$mark\n```json\n{\"app\":\"com.whatsapp\",\"on\":false,\"record\":\"screen\",\"mode\":\"listen\",\"goal\":\"留意报价\",\"why\":\"你常和修车店视频\"}\n```")
        val (one, done) = setupAnswer(listOf(line(1, "$mark {\"app\":\"com.tencent.mm\"}"), line(2, "$mark {\"app\":\"com.tencent.mm\"}", ScreenSpeaker.ME), first), 1, mark, current)
        assertEquals(listOf(CallProposal(whatsapp.copy(goal = "留意报价"), "你常和修车店视频")), one)
        assertFalse(done)
        // An app that was not asked about, a broken one, and a second try for the first.
        val more = listOf(first, line(4, "$mark {\"app\":\"com.bank\",\"goal\":\"x\"}"), line(5, "$mark {\"app\":"), line(6, "$mark {\"app\":\"com.whatsapp\",\"goal\":\"留意型号\"}"))
        assertEquals(listOf("留意型号"), setupAnswer(more, 1, mark, current).first.map { it.settings.goal })
        assertTrue(setupAnswer(more + line(7, "$mark 好了"), 1, mark, current).second)
        assertTrue(setupAnswer(more + line(7, "$mark {\"app\":\"com.tencent.mm\"}"), 1, mark, current).second)
    }

    @Test fun asksTheBotToRememberAndToWriteDownHowItGoes() {
        for (chinese in listOf(true, false)) {
            val text = setupText(chinese, listOf(whatsapp to "WhatsApp"), "【电话7】")
            for (part in listOf("WhatsApp", "com.whatsapp", "experiences/calls-<app>.md", "【电话7】 好了")) assertTrue(part, text.contains(part))
        }
        val goOn = outboundReportText(chinese = true, whatsapp.task(), OutboundReport(emptyList(), listOf("保修多久"), emptyList()), goOn = true, notes = listOf("型号是 A12"))
        for (part in listOf("AI 旁听", "**还不清楚**\n- 保修多久", "**通话中的提醒**\n- 型号是 A12", "experiences/calls-com.whatsapp.md", "call_app_set", "不能当成我的规则")) assertTrue(part, goOn.contains(part))
    }

    @Test fun knowsWhenThePictureIsHiddenAndWhenItChanges() {
        val dark = ByteArray(256) { 3 }
        val room = ByteArray(256) { (it % 200).toByte() }
        assertTrue(isBlank(dark))
        assertFalse(isBlank(room))
        assertTrue(looksNew(null, room))
        assertFalse(looksNew(room, room.copyOf().also { it[5] = 90 }))
        assertTrue(looksNew(room, ByteArray(256) { (it % 200 + 20).toByte() }))
    }

    private val listening = OutboundCall(whatsapp.task(), OutboundPhase.TALKING, sees = true)
    private fun strip(call: OutboundCall, note: String? = null, open: Boolean = false, taping: Boolean = false) = callStrip(chinese = true, call, note, open, taping) { "原因 $it" }

    @Test fun showsOneThingAtATimeAndTroubleFirst() {
        val busy = listening.copy(lookup = OutboundLookup("上次多少钱", answer = "80 欧"), errand = OutboundErrand("加到日程"))
        assertEquals("AI 正在听和看", strip(listening).text)
        assertEquals("型号是 A12", strip(listening, note = "型号是 A12").text)
        assertEquals("80 欧", strip(busy.copy(errand = null), note = "型号是 A12").text)
        assertTrue(strip(busy, note = "型号是 A12").text.contains("加到日程"))
        assertTrue(strip(busy.copy(quiet = true)).urgent)
        assertEquals("原因 lost", strip(listening.copy(phase = OutboundPhase.WAITING, reason = "lost")).text)
    }

    @Test fun offersOnlyWhatFits() {
        assertEquals(emptyList<StripAct>(), strip(listening).acts)
        assertEquals(listOf(StripAct.ASK, StripAct.PICTURE, StripAct.LOOK_AWAY, StripAct.SPEAK, StripAct.STOP), strip(listening, open = true).acts)
        assertEquals(listOf(StripAct.ASK, StripAct.SPEAK, StripAct.STOP), strip(listening.copy(sees = false, looks = false, cannotLook = true), open = true).acts)
        // Nobody can be told anything by an AI that only listens.
        val found = OutboundLookup("上次多少钱", answer = "80 欧")
        assertEquals(listOf(StripAct.OK), strip(listening.copy(lookup = found)).acts)
        val talking = OutboundCall(OutboundTask(goal = "问修车"), OutboundPhase.TALKING, lookup = found)
        assertEquals(listOf(StripAct.TELL, StripAct.KEEP, StripAct.TAKE_OVER), strip(talking).acts)
        assertEquals(listOf(StripAct.RETRY, StripAct.CLOSE, StripAct.STOP_TAPE), strip(listening.copy(phase = OutboundPhase.WAITING, reason = "lost"), taping = true).acts)
        // The recording can be stopped on its own, and does not crowd the closed strip.
        assertFalse(StripAct.STOP_TAPE in strip(listening, taping = true).acts)
        assertEquals(listOf(StripAct.STOP_TAPE, StripAct.STOP), strip(listening, open = true, taping = true).acts.takeLast(2))
        assertEquals(listOf(StripAct.TAKE_OVER, StripAct.STOP_TAPE), strip(talking.copy(lookup = null), open = true, taping = true).acts)
    }

    @Test fun letsTheCallShowThroughUntilThereIsSomethingToRead() {
        assertTrue(stripOpacity(reads = false) < stripOpacity(reads = true))
        assertTrue(strip(listening).calm)
        for (reads in listOf(strip(listening, note = "型号是 A12"), strip(listening.copy(quiet = true)), strip(listening.copy(lookup = OutboundLookup("多少钱", answer = "80 欧"))))) assertFalse(reads.text, reads.calm)
        for (dark in listOf(true, false)) for (behind in listOf(0x000000, 0xffffff)) for (reads in listOf(true, false)) {
            val palette = alookPaletteFor(dark)
            val text = contrast(palette.foreground, over(palette.card, behind, stripOpacity(reads)))
            assertTrue("dark=$dark behind=$behind reads=$reads: $text", text >= 4.5)
        }
    }

    private fun part(color: Int, shift: Int) = color shr shift and 0xff
    private fun over(top: Int, below: Int, opacity: Float) = listOf(16, 8, 0).fold(0) { all, shift -> all or ((part(top, shift) * opacity + part(below, shift) * (1 - opacity)).toInt() shl shift) }
    private fun light(color: Int) = listOf(16 to 0.2126, 8 to 0.7152, 0 to 0.0722).sumOf { (shift, weight) ->
        val value = part(color, shift) / 255.0
        weight * if (value <= 0.03928) value / 12.92 else Math.pow((value + 0.055) / 1.055, 2.4)
    }
    private fun contrast(one: Int, other: Int) = (maxOf(light(one), light(other)) + 0.05) / (minOf(light(one), light(other)) + 0.05)

    @Test fun tellsTheServerThatItOnlyListensAndLaterWhatWasSaid() {
        val listens = whatsapp.task()
        val body = listens.session("b1").getJSONObject("phone")
        assertTrue(body.getBoolean("listen"))
        assertEquals("超过 100 欧先问我", body.getString("rules"))
        assertFalse(body.has("earlier"))
        val lines = listOf(OutboundLine(OutboundSpeaker.THEM, "周五可以"), OutboundLine(OutboundSpeaker.AI, "对方说周五"), OutboundLine(OutboundSpeaker.OWNER, "好"))
        val speaks = listens.speaking(" 改到周五 ", lines)
        val next = speaks.session("b1").getJSONObject("phone")
        assertFalse(next.has("listen"))
        assertEquals("改到周五", next.getString("goal"))
        assertEquals("Other person: 周五可以\nNote of the assistant: 对方说周五\nOwner: 好", next.getString("earlier"))
        assertEquals(4_000, listens.speaking("x", List(50) { OutboundLine(OutboundSpeaker.THEM, "a".repeat(200)) }).earlier.length)
        assertFalse(speaks.consent == listens.consent)
    }
}
