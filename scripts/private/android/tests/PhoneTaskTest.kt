package ai.alook.android

import org.junit.Assert.*
import org.junit.Test

class PhoneTaskTest {
    @Test fun onlyFreshOwnerTasks() {
        val text = "帮我在手机计算器按两个数字"
        assertTrue(PhoneTask.starts("u","u",4,3,text))
        assertFalse(PhoneTask.starts("u","x",4,3,text))
        assertFalse(PhoneTask.starts("u","u",3,3,text))
        assertFalse(PhoneTask.starts("u","u",4,3,"Alook 手机 · $text"))
        assertFalse(PhoneTask.starts("u","u",4,3,"明天开会"))
    }
    @Test fun freshBotAndMarker() {
        assertEquals("tap 1 2",PhoneTask.response("a","a",4,3,"m","m tap 1 2"))
        assertNull(PhoneTask.response("a","b",4,3,"m","m tap 1 2"))
        assertNull(PhoneTask.response("a","a",3,3,"m","m tap 1 2"))
        assertNull(PhoneTask.response("a","a",4,3,"m","old tap 1 2"))
    }
    @Test fun mapsUsingWindowOriginAndSize() {
        assertEquals("tap 550 1220",PhoneTask.action("tap 500 500",1080,2400,10,20))
        assertEquals("swipe 0 0 1078 2397",PhoneTask.action("swipe 0 0 999 999",1080,2400,0,0))
        for (bad in listOf("tap 0 1000","tap -1 5","tap 1 2\ntap 3 4","screenshot","tap 5 6 7","shell")) {
            assertNull(PhoneTask.action(bad,1080,2400,0,0))
        }
    }
    @org.junit.Test fun ruleControlRequiresExplicitTaskPrefix() {
        org.junit.Assert.assertFalse(PhoneTask.starts("u", "u", 2, 1, "[Alook 手机规则] 打开手机"))
        org.junit.Assert.assertTrue(PhoneTask.starts("u", "u", 2, 1, "[手机任务] [Alook 手机规则] 打开手机"))
        org.junit.Assert.assertFalse(PhoneTask.starts("u", "bot", 2, 1, "[手机任务] [Alook 手机规则] 打开手机"))
    }

}
