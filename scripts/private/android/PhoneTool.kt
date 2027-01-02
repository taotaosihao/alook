package ai.alook.android

import java.net.URI

internal const val PHONE_TOOLS_ORIGIN = "https://agents.gewulogic.com"
internal const val PHONE_TOOL_WEB_PAGE = "alook-phone-tool-web-page"
internal const val PRIVATE_DM = "alook-private-dm"
internal const val PRIVATE_DRAFT = "alook-private-draft"

internal enum class PhoneToolWebPage(val path: String) {
    DEVICES("/c/me/machines"),
    SCHEDULE("/c/me/schedule"),
    TASKS("/c/me/schedule?tab=tasks"),
    NOTES("/c/me/schedule?tab=notes"),
}

/** The page an app shortcut or the quick window asks for. The fragment stays on the phone and is not sent to the server. */
internal fun communityAddress(page: String?, dm: String?, draft: String?): String? {
    PhoneToolWebPage.entries.firstOrNull { it.name == page }?.let { return PHONE_TOOLS_ORIGIN + it.path }
    if (dm == null || !dm.matches(Regex("[A-Za-z0-9_-]{1,128}"))) return null
    val text = draft?.trim().orEmpty()
    val encoded = if (text.isEmpty()) "" else "#quick-draft=" + java.net.URLEncoder.encode(text, "UTF-8").replace("+", "%20")
    return "$PHONE_TOOLS_ORIGIN/c/me/$dm$encoded"
}

internal enum class PhoneTool(val action: String) {
    SETTINGS("settings"),
    CONTROL("control"),
    PREVIEW("preview"),
    FILES("files"),
    TERMINAL("terminal"),
    DESKTOP("desktop"),
    RUNTIME("runtime"),
    RULES("rules"),
    CALL("call"),
    PAGES("pages"),
    PERMISSIONS("permissions"),
    QUICK("quick"),
    DIAGNOSTICS("diagnostics"),
    UPDATES("updates");

    companion object {
        fun fromAction(action: String?): PhoneTool? = entries.firstOrNull { it.action == action }
    }
}

internal fun isPhoneToolsPage(url: String?): Boolean {
    val uri = url?.let { runCatching { URI(it).normalize() }.getOrNull() } ?: return false
    val path = uri.rawPath ?: return false
    return uri.scheme.equals("https", ignoreCase = true) &&
        uri.host.equals("agents.gewulogic.com", ignoreCase = true) &&
        (uri.port == -1 || uri.port == 443) && uri.rawUserInfo == null &&
        (path == "/c" || path.startsWith("/c/"))
}

internal fun admitsPhoneToolsMessage(isMainFrame: Boolean, sourceOrigin: String, url: String?): Boolean =
    isMainFrame && sourceOrigin == PHONE_TOOLS_ORIGIN && isPhoneToolsPage(url)
