package ai.alook.android

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PhoneStepsTest {
    @After fun clear() = PhoneSteps.clear()

    @Test fun anApprovedStepStaysOneStep() {
        PhoneSteps.finish(failed = false)
        PhoneSteps.begin("点击「发送」", asking = true)
        PhoneSteps.begin("点击「发送」")
        PhoneSteps.finish(failed = false)
        PhoneSteps.begin("往后翻")
        PhoneSteps.finish(failed = true)
        PhoneSteps.finish(failed = false)
        assertEquals(listOf(PhoneStep("点击「发送」", PhoneStep.State.DONE), PhoneStep("往后翻", PhoneStep.State.FAILED)), PhoneSteps.current.value)
        val sent = PhoneSteps.json(1)
        assertEquals(1, sent.length())
        assertEquals("往后翻", sent.getJSONObject(0).getString("text"))
        assertEquals("failed", sent.getJSONObject(0).getString("state"))
        repeat(30) { PhoneSteps.begin("$it"); PhoneSteps.finish(failed = false) }
        assertEquals(20, PhoneSteps.current.value.size)
        assertEquals("29", PhoneSteps.current.value.last().text)
    }

    @Test fun stepsAreSaidInPlainWords() {
        assertEquals("打开「微信」", phoneStepText(true, "app_start", "微信", ""))
        assertEquals("在「搜索」输入「张三 你好」", phoneStepText(true, "input", "搜索", "张三\n你好"))
        assertEquals("输入「你好」", phoneStepText(true, "input", "", "你好"))
        assertEquals("点击「没有名称的位置」", phoneStepText(true, "click", " ", ""))
        assertEquals("Press Back", phoneStepText(false, "back", "", "back"))
        assertEquals("点击「${"长".repeat(39)}…」", phoneStepText(true, "tap_point", "长".repeat(80), ""))
        for (tool in listOf("screen_read", "screenshot", "wait")) assertNull(phoneStepText(true, tool, "", ""))
    }
}
