package ai.alook.android

import android.view.inputmethod.EditorInfo

/** Decides on the device which steps need the owner. The Mac app keeps the same rules in mac-control/src/policy.rs. */
internal object ScreenPolicy {
    private val chinese = listOf(
        "发送", "发出", "群发", "发红包", "塞钱", "支付", "付款", "转账", "充值", "提现", "购买", "抢购", "下单", "提交",
        "删除", "移除", "清空", "抹掉", "卸载", "注销", "退出登录", "发布", "发表", "拨打", "呼叫", "语音通话", "视频通话", "授权", "允许",
    )
    private val chineseNegations = listOf("已", "未", "不", "取消", "正在", "停止")
    private val english = setOf(
        "send", "pay", "buy", "purchase", "checkout", "transfer", "delete", "remove", "erase", "uninstall",
        "publish", "post", "submit", "call", "authorize", "allow",
    )
    private val englishPhrases = listOf("place order", "sign out", "log out", "empty trash")
    private val englishNegations = setOf("not", "t", "dont", "cancel", "never")
    private val resources = setOf("send", "pay", "delete", "remove", "transfer", "purchase", "checkout")
    private val agree = setOf("确定", "确认", "好", "好的", "是", "继续", "ok", "yes", "confirm", "continue", "done", "完成")
    private val lookups = listOf("search", "搜索", "查找", "url", "网址", "地址栏", "address bar")
    private const val SHORT_CHINESE = 16
    private const val SHORT_ENGLISH = 40
    private const val DIALOG_ELEMENTS = 20

    fun sensitive(text: String, anyLength: Boolean = false): Boolean {
        val label = text.trim().lowercase()
        if (anyLength || label.length <= SHORT_CHINESE) for (word in chinese) {
            var at = label.indexOf(word)
            while (at >= 0) {
                if (chineseNegations.none { label.substring(0, at).endsWith(it) }) return true
                at = label.indexOf(word, at + word.length)
            }
        }
        if (!anyLength && label.length > SHORT_ENGLISH) return false
        val words = label.split(Regex("[^a-z]+")).filter(String::isNotEmpty)
        if (words.withIndex().any { (at, word) -> word in english && words.getOrNull(at - 1) !in englishNegations }) return true
        return englishPhrases.any { " ${words.joinToString(" ")} ".contains(" $it ") }
    }

    private fun sensitiveResource(resource: String) = resource.substringAfterLast('/')
        .replace(Regex("([a-z])([A-Z])"), "$1_$2").lowercase().split(Regex("[^a-z]+")).any { it in resources }

    /** [names] label the pressed element, [screen] the rest of its window, [draft] is unsent text in the focused field. */
    fun pressNeedsOwner(names: List<String>, resource: String, screen: List<String>, draft: Boolean): Boolean {
        val labels = names.filter(String::isNotBlank)
        if (labels.any(::sensitive) || sensitiveResource(resource)) return true
        if (labels.isEmpty()) return draft
        return labels.any { it.trim().lowercase() in agree } && screen.size <= DIALOG_ELEMENTS &&
            screen.any { sensitive(it, anyLength = true) }
    }

    fun submitNeedsOwner(imeAction: Int?, names: List<String>): Boolean = when (imeAction) {
        EditorInfo.IME_ACTION_SEARCH, EditorInfo.IME_ACTION_GO, EditorInfo.IME_ACTION_NEXT, EditorInfo.IME_ACTION_PREVIOUS -> false
        else -> names.none { name -> lookups.any { name.lowercase().contains(it) } }
    }
}

internal data class ScreenConsent(val app: String, val step: String, val content: String)
