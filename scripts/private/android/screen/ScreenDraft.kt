package ai.alook.android

/** Unsent quick window content. A new capture replaces the old one and never touches [text]. */
internal data class ScreenDraft(
    val text: String = "",
    val context: ScreenContext? = null,
    val image: String? = null,
) {
    fun receive(context: ScreenContext?, image: String?): ScreenDraft =
        if (context == null && image == null) this else copy(context = context, image = image)

    fun sendable(attach: Boolean) = text.isNotBlank() || attach && (image != null || context?.isEmpty == false)
}

internal fun screenImageName(name: String?): String? =
    name?.takeIf { it.startsWith("screen-") && it.endsWith(".jpg") && !it.contains('/') }
