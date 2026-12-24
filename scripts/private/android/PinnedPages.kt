package ai.alook.android

import android.content.Context
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject

internal const val PINNED_PAGE_TITLE_MAX = 100

internal data class PinnedPage(val id: String?, val title: String, val url: String)

internal class PinImport(val remaining: List<PinnedPage>, val full: Boolean)

/** Moves pins saved before sync existed to the account. What could not be saved stays on the phone. */
internal fun importPins(local: List<PinnedPage>, synced: Set<String>, save: (PinnedPage) -> Int?): PinImport {
    val remaining = mutableListOf<PinnedPage>()
    var full = false
    for ((index, pin) in local.withIndex()) {
        if (pin.url in synced) continue
        when (save(pin)) {
            null -> Unit
            409 -> {
                full = true
                remaining += local.drop(index).filter { it.url !in synced }
                break
            }
            else -> remaining += pin
        }
    }
    return PinImport(remaining, full)
}

/** Pages pinned to the account, with a copy for offline use that only the same sign-in can read. */
internal class PinnedPages(context: Context) {
    class Snapshot(val pages: List<PinnedPage>, val localOnly: List<PinnedPage>, val full: Boolean)

    private val prefs = context.getSharedPreferences("page_pins", 0)

    private fun parse(text: String?): List<PinnedPage> = runCatching {
        val rows = JSONArray(text ?: "[]")
        (0 until rows.length()).map { rows.getJSONObject(it) }.filter { webAddress(it.getString("url")) }
            .map { PinnedPage(it.optString("id").ifBlank { null }, it.getString("title"), it.getString("url")) }
    }.getOrDefault(emptyList())

    private fun json(pages: List<PinnedPage>) = JSONArray(pages.map {
        JSONObject().put("id", it.id.orEmpty()).put("title", it.title).put("url", it.url)
    }).toString()

    fun cached(): Snapshot {
        val session = PersonalApi().sessionKey()
        val pages = if (session != null && prefs.getString("cache_session", null) == session) parse(prefs.getString("cache", null)) else emptyList()
        return Snapshot(pages, parse(prefs.getString("pins", null)), full = false)
    }

    private fun save(api: PersonalApi, pin: PinnedPage) =
        api.request("pinned-pages", JSONObject().put("title", pin.title.trim().take(PINNED_PAGE_TITLE_MAX)).put("url", pin.url))

    private fun fetch(api: PersonalApi) = parse(api.request("pinned-pages").getJSONArray("pages").toString())

    /** Runs on a worker thread. The API is bound to one sign-in, so an account switch fails instead of mixing accounts. */
    @Synchronized
    fun sync(change: (PersonalApi) -> Unit = {}): Snapshot {
        val api = checkNotNull(PersonalApi().bindSession()) { "signed_out" }
        change(api)
        var pages = fetch(api)
        val local = parse(prefs.getString("pins", null))
        var full = false
        var remaining = local
        if (local.isNotEmpty()) {
            val result = importPins(local, pages.map { it.url }.toSet()) { pin ->
                try {
                    save(api, pin)
                    null
                } catch (error: PersonalApiException) {
                    if (error.status == 401 || error.status >= 500) throw error
                    error.status
                }
            }
            remaining = result.remaining
            full = result.full
            pages = fetch(api)
            check(prefs.edit().putString("pins", json(remaining)).commit())
        }
        prefs.edit().putString("cache", json(pages)).putString("cache_session", api.sessionKey()).apply()
        return Snapshot(pages, remaining, full)
    }

    fun add(title: String, url: String) = sync { save(it, PinnedPage(null, title, url)) }

    fun remove(page: PinnedPage): Snapshot {
        if (page.id == null) {
            prefs.edit().putString("pins", json(parse(prefs.getString("pins", null)).filter { it.url != page.url })).commit()
            return cached()
        }
        return sync { api ->
            try {
                api.request("pinned-pages/" + Uri.encode(page.id), method = "DELETE")
            } catch (error: PersonalApiException) {
                if (error.status != 404) throw error // Already removed on another device.
            }
        }
    }
}
