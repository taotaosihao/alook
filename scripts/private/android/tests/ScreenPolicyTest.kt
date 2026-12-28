package ai.alook.android

import android.view.inputmethod.EditorInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ScreenPolicyTest {
    private fun press(vararg names: String, resource: String = "", screen: List<String> = emptyList(), draft: Boolean = false) =
        ScreenPolicy.pressNeedsOwner(names.toList(), resource, screen, draft)

    @Test fun asksBeforeSendingPayingAndDeleting() {
        for (name in listOf("发送", "发送给朋友", "立即支付", "确认付款", "删除", "退出登录", "提交订单", "允许",
            "Send", "Pay now", "Delete chat", "Place order", "Log out", "Allow")) assertTrue(name, press(name))
        assertTrue(press("", resource = "com.example:id/btnSend"))
        assertTrue(press("", resource = "com.example:id/send_button"))
    }

    @Test fun ordinaryStepsDoNotAsk() {
        for (name in listOf("已发送", "未付款", "取消发送", "不允许", "张三", "设置", "Settings", "Sender", "Don't allow", "Cancel delete", "Payments")) {
            assertFalse(name, press(name))
        }
        assertFalse(press("昨天那份文件我已经看过了，记得把旧的那一版删除，然后告诉我一声"))
        assertFalse(press("", resource = "com.example:id/sender_name"))
    }

    @Test fun aNamelessButtonAsksOnlyWhileSomethingIsUnsent() {
        assertTrue(press("", draft = true))
        assertFalse(press(""))
        assertFalse(press("表情", draft = true))
    }

    @Test fun agreeingToADangerousQuestionAsks() {
        assertTrue(press("确定", screen = listOf("要删除这段聊天记录吗？", "取消", "确定")))
        assertTrue(press("OK", screen = listOf("Delete this file?", "Cancel", "OK")))
        assertFalse(press("确定", screen = listOf("选择日期", "取消", "确定")))
        assertFalse(press("确定", screen = List(30) { "删除" }))
    }

    @Test fun enterAsksUnlessItSearches() {
        assertFalse(ScreenPolicy.submitNeedsOwner(EditorInfo.IME_ACTION_SEARCH, emptyList()))
        assertFalse(ScreenPolicy.submitNeedsOwner(null, listOf("搜索")))
        assertTrue(ScreenPolicy.submitNeedsOwner(EditorInfo.IME_ACTION_SEND, listOf("说点什么")))
        assertTrue(ScreenPolicy.submitNeedsOwner(null, listOf("")))
    }

    @Test fun approvalCoversOnlyTheSameStep() {
        val approved = ScreenConsent("chat", "发送", "晚上见")
        assertEquals(approved, ScreenConsent("chat", "发送", "晚上见"))
        assertFalse(approved == ScreenConsent("chat", "发送", "别来了"))
    }
}
