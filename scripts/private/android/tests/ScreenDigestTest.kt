package ai.alook.android

import org.junit.Assert.assertEquals
import org.junit.Test

class ScreenDigestTest {
    private fun node(text: String, type: String = "TextView", resource: String = "", editable: Boolean = false, clickable: Boolean = false, description: String = "") =
        Element(type, resource, text, description, 1, 2, editable, clickable, false, true, null, false)
    private val article = node("The first long paragraph of the page the owner is reading.")

    @Test fun keepsThePageAndDropsControls() {
        assertEquals(article.text, pageText(listOf(
            node("Share", "Button"), node("Home", clickable = true), node("typed secret", "EditText", editable = true), article, article,
        )))
    }

    @Test fun fallsBackToEverythingWhenLittleIsLeft() {
        assertEquals("Play\nLevel 3\nBack", pageText(listOf(node("Play", "Button"), node("Level 3"), node("", "ImageView", description = "Back"))))
    }

    @Test fun readsTheAddressBarOnlyWhenItHoldsAnAddress() {
        fun bar(text: String) = listOf(node(text, "EditText", "com.android.chrome:id/url_bar", editable = true))
        assertEquals("https://example.com/a?b=1", pageAddress(bar("example.com/a?b=1")))
        assertEquals("http://example.com", pageAddress(bar("http://example.com")))
        assertEquals("", pageAddress(bar("weather tomorrow")))
        assertEquals("", pageAddress(listOf(node("example.com"))))
    }

    @Test fun prefersTheWindowTitle() {
        val heading = node("Inbox", resource = "app:id/title")
        assertEquals("Chat with Lin", pageTitle(listOf(heading), "Chat with Lin", "Mail"))
        assertEquals("Inbox", pageTitle(listOf(heading), "Mail", "Mail"))
    }

    @Test fun limitDoesNotSplitEmoji() {
        val text = "a".repeat(SCREEN_TEXT_LIMIT - 1)
        assertEquals(text, bounded("$text🙂"))
    }

    @Test fun splitsASharedLinkFromItsText() {
        assertEquals(ScreenContext(CONTEXT_SHARED, "", "好文章", "https://example.com/a", ""), sharedContext("", "好文章 https://example.com/a"))
        assertEquals(ScreenContext(CONTEXT_SHARED, "", "", "", "只是一段话"), sharedContext("", "只是一段话"))
        assertEquals(ScreenContext(CONTEXT_SHARED, "", "标题", "https://example.com/a", "摘要"), sharedContext("标题", "摘要\nhttps://example.com/a"))
    }
}
