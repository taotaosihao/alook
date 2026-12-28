package ai.alook.android

import android.os.Bundle

internal const val CONTEXT_SCREEN = "屏幕"
internal const val CONTEXT_SHARED = "分享"
internal const val SCREEN_TEXT_LIMIT = 12_000

/** What the phone read or received, kept apart from the owner's own words. */
internal data class ScreenContext(
    val kind: String = CONTEXT_SCREEN,
    val app: String = "",
    val title: String = "",
    val url: String = "",
    val text: String = "",
) {
    val isEmpty get() = url.isBlank() && text.isBlank()
    val label get() = listOf(app, title).filter { it.isNotBlank() }.joinToString(" · ")
}

internal fun ScreenContext.toBundle() = Bundle().apply {
    putString("kind", kind); putString("app", app); putString("title", title); putString("url", url); putString("text", text)
}
internal fun Bundle.toScreenContext() = ScreenContext(
    getString("kind", CONTEXT_SCREEN), getString("app", ""), getString("title", ""), getString("url", ""), getString("text", ""),
)

private val ADDRESS_BARS = setOf(
    "url_bar", "location_bar_edit_text", "mozac_browser_toolbar_url_view", "url_field", "address_bar", "address_bar_edit_text", "search_box_url",
)
private val WEB_ADDRESS = Regex("(?:https?://)?[\\w-]+(?:\\.[\\w-]+)+(?::\\d+)?(?:[/?#]\\S*)?")
private const val MENU_WORD = 6
private const val SHORT_PAGE = 40

private fun Element.isControl() = type.endsWith("Button") || type.contains("Tab") || type == "CheckBox" || type == "Switch" || checked != null
private fun name(element: Element) = element.resource.substringAfterLast('/')

internal fun pageAddress(elements: Collection<Element>): String = elements.asSequence()
    .filter { name(it) in ADDRESS_BARS }.map { it.text.trim() }
    .firstOrNull { WEB_ADDRESS.matches(it) }
    ?.let { if (it.startsWith("http")) it else "https://$it" }.orEmpty()

/** The page itself, without buttons, tabs and menu words. Falls back to everything when little is left. */
internal fun pageText(elements: Collection<Element>): String {
    val body = elements.asSequence().filterNot { it.isControl() || it.editable || name(it) in ADDRESS_BARS }
        .map { it to it.text.trim() }
        .filter { (item, text) -> text.isNotEmpty() && !(item.clickable && text.length <= MENU_WORD) }
        .map { it.second }.distinct().toList()
    val lines = if (body.sumOf { it.length } >= SHORT_PAGE) body
        else elements.map { it.text.ifBlank { it.description }.trim() }.filter { it.isNotEmpty() }.distinct()
    return bounded(lines.joinToString("\n"))
}

internal fun pageTitle(elements: Collection<Element>, window: String, app: String): String =
    window.trim().takeIf { it.isNotEmpty() && it != app }?.take(80)
        ?: elements.firstOrNull { !it.editable && name(it).contains("title") && it.text.isNotBlank() && it.text.length <= 40 }?.text?.trim().orEmpty()

internal fun bounded(text: String): String = text.take(SCREEN_TEXT_LIMIT).dropLastWhile { it.isHighSurrogate() }

private val LINK = Regex("https?://[^\\s\"'<>，。）】]+")

internal fun sharedContext(subject: String, text: String): ScreenContext {
    val url = LINK.find(text)?.value?.trimEnd('.', ',', ')', '!', '?').orEmpty()
    val rest = if (url.isEmpty()) text.trim() else text.replace(url, "").trim()
    val title = subject.trim().ifEmpty { if (url.isEmpty()) "" else rest.lineSequence().first().trim() }.take(80)
    return ScreenContext(CONTEXT_SHARED, "", title, url, bounded(if (rest == title) "" else rest))
}
