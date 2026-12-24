package ai.alook.android

/** Why a requested capture did not deliver what the user asked for. */
internal enum class ScreenCaptureProblem { UNREADABLE, NO_IMAGE, NEEDS_ANDROID_14 }

internal fun captureProblem(capture: ScreenCapture?, sdk: Int): ScreenCaptureProblem? = when {
    capture == null -> null
    capture.requestedImage && capture.jpeg == null ->
        if (sdk < 34) ScreenCaptureProblem.NEEDS_ANDROID_14 else ScreenCaptureProblem.NO_IMAGE
    capture.text.isBlank() && capture.jpeg == null -> ScreenCaptureProblem.UNREADABLE
    else -> null
}

/** Quick chat content. [captured] is the text the last capture filled in, so an unchanged draft can be replaced. */
internal data class ScreenDraft(
    val text: String = "",
    val captured: String = "",
    val image: String? = null,
    val source: String = "",
) {
    val edited get() = text != captured

    fun receive(text: String, image: String?, source: String): ScreenDraft {
        if (text.isBlank() && image == null) return this
        if (!edited) return ScreenDraft(text, text, image, source)
        val added = text.trim().takeIf { it.isNotEmpty() && it !in this.text }
        return copy(
            text = listOfNotNull(this.text.trimEnd().takeIf { it.isNotEmpty() }, added).joinToString("\n\n"),
            image = image ?: this.image,
            source = if (image != null) source else this.source,
        )
    }
}

internal fun screenImageName(name: String?): String? =
    name?.takeIf { it.startsWith("screen-") && it.endsWith(".jpg") && !it.contains('/') }
