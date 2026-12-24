package ai.alook.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.Locale

class PhoneRuleFormTest {
    private val ready = RuleForm(app = "com.example.chat", instruction = "Summarize", botId = "bot")
    private fun selector(form: RuleForm) = form.selector("rule", 3).also { assertNull(form.problem()) }

    @Test fun reportsTheFirstMissingFieldOfTheChosenTrigger() {
        assertEquals(RuleProblem.APP, ready.copy(app = null).problem())
        assertEquals(RuleProblem.PERCENT, ready.copy(trigger = RuleTrigger.BATTERY, percent = "0").problem())
        val place = ready.copy(trigger = RuleTrigger.GEOFENCE, name = "Office", place = RulePlace(1.0, 2.0))
        assertEquals(RuleProblem.PLACE, place.copy(name = " ").problem())
        assertEquals(RuleProblem.LOCATION, place.copy(place = null).problem())
        assertEquals(RuleProblem.RADIUS, place.copy(radius = "49").problem())
        assertEquals(RuleProblem.INSTRUCTION, ready.copy(instruction = " ").problem())
        assertEquals(RuleProblem.INSTRUCTION, ready.copy(instruction = "a".repeat(8001)).problem())
        assertEquals(RuleProblem.BOT, ready.copy(botId = null).problem())
        assertEquals(RuleProblem.COOLDOWN, ready.copy(cooldown = "86401").problem())
    }

    @Test fun ignoresFieldsTheTriggerDoesNotUse() {
        val leftovers = ready.copy(trigger = RuleTrigger.HEADSET, app = null, percent = "x", radius = "", name = "Office")
        assertEquals(mapOf("type" to "headset", "plugged" to true), selector(leftovers))
    }

    @Test fun buildsTheSelectorTheEngineCompares() {
        assertEquals(mapOf("type" to "notification", "packageName" to "com.example.chat"), selector(ready))
        assertEquals(mapOf("type" to "battery", "percent" to 15, "direction" to "above"),
            selector(ready.copy(trigger = RuleTrigger.BATTERY, option = 1, percent = "15")))
        assertEquals(mapOf("type" to "wifi", "connected" to false), selector(ready.copy(trigger = RuleTrigger.WIFI, option = 1)))
        assertEquals(mapOf("type" to "bluetooth", "connected" to true, "deviceName" to "Car"),
            selector(ready.copy(trigger = RuleTrigger.BLUETOOTH, name = " Car ")))
        assertEquals(mapOf("type" to "display", "state" to "unlock"), selector(ready.copy(trigger = RuleTrigger.DISPLAY, option = 2)))
        assertEquals(
            mapOf("type" to "geofence", "ruleId" to "rule", "revision" to 3, "alias" to "Office", "latitude" to 1.0,
                "longitude" to 2.0, "radiusMeters" to 200.0, "entering" to false),
            selector(ready.copy(trigger = RuleTrigger.GEOFENCE, option = 1, name = "Office", place = RulePlace(1.0, 2.0))),
        )
    }

    @Test fun formatsTheTimeTheSameInEveryLanguage() {
        val before = Locale.getDefault()
        try {
            Locale.setDefault(Locale.forLanguageTag("ar-EG-u-nu-arab"))
            assertEquals("08:05", selector(ready.copy(trigger = RuleTrigger.TIMER, hour = 8, minute = 5))["time"])
        } finally {
            Locale.setDefault(before)
        }
    }

    @Test fun catchesUpMinutesThatALateTickSkipped() {
        assertEquals(emptyList<Int>(), ruleMinutes(600, 600))
        assertEquals(listOf(601), ruleMinutes(600, 601))
        assertEquals(listOf(1439, 0, 1), ruleMinutes(1438, 1))
        // Asleep since the evening, and the 08:00 alarm arrives at 08:07.
        val morning = ruleMinutes(22 * 60, 8 * 60 + 7)
        assertEquals(30, morning.size)
        assertEquals(true, 8 * 60 in morning)
        assertEquals(8 * 60 + 7, morning.last())
    }

    @Test fun findsTheNextTimer() {
        assertNull(minutesUntilNext(emptySet(), 600))
        assertEquals(5, minutesUntilNext(setOf(605, 700), 600))
        assertEquals(1440, minutesUntilNext(setOf(600), 600))
        assertEquals(61, minutesUntilNext(setOf(0), 1379))
    }
}
