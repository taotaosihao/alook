package ai.alook.android

import java.io.File
import org.junit.Assert.*
import org.junit.Test

class RuntimeAccountTest {
    @Test fun keepsProviderPrefixesAndSeparatesAccounts() {
        val base = File("/rt")
        val url = normalizeEndpoint("https://EXAMPLE.org:8443/api/v1/")
        assertEquals("https://example.org:8443/api/v1", url)
        assertEquals(officialEndpoint, normalizeEndpoint(""))
        assertEquals(File(base, "codex"), profileDir(base, null))
        assertNotEquals(profileDir(base, officialEndpoint), profileDir(base, url))
        assertNotEquals(profileDir(base, url), profileDir(base, "$url/other"))
    }

    @Test fun rejectsAmbiguousDestinations() {
        for (url in listOf("http://test", "https://x@y", "https://x/v1?key=a", "https://x/#foo", "https://x/v1/responses", "https://x:65536")) {
            assertTrue(url, runCatching { normalizeEndpoint(url) }.isFailure)
        }
    }
}
