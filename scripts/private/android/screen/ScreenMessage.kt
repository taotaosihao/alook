package ai.alook.android

import org.json.JSONObject

private const val MESSAGE_LIMIT = 4000
private const val SMALLEST_QUOTE = 300
private val SECTION = Regex("^\\[Alook 附加信息 · ([^\\]\\n]{1,160})]$")
private val AUTOMATIC = Regex("^(?:\\[手机任务] )?\\[Alook (待办提醒|手机规则)] ?")

internal data class TextFile(val name: String, val text: String)
internal data class OutgoingMessage(val content: String, val files: List<TextFile> = emptyList())

internal fun sectionTitle(vararg parts: String): String =
    parts.map { it.replace(Regex("[\\]\\s]+"), " ").trim() }.filter { it.isNotEmpty() }.joinToString(" · ").take(160).trim()

internal fun quoteOutsideText(text: String): String =
    text.split(Regex("\\r\\n?|\\n")).joinToString("\n") { if (it.isEmpty()) ">" else "> $it" }

/** The owner's words come first; what the phone read follows as a separate, quoted part. */
internal fun composeMessage(text: String, context: ScreenContext?): OutgoingMessage {
    val files = mutableListOf<TextFile>()
    var own = text.trim()
    if (own.length > MESSAGE_LIMIT) {
        files.add(TextFile("message.txt", own))
        own = cut(own, 3000) + "\n…完整内容见附件 message.txt。"
    }
    if (context == null || context.isEmpty) return OutgoingMessage(own, files)
    val header = "[Alook 附加信息 · ${sectionTitle(context.kind, context.app, context.title)}]\n"
    val quoted = quoteOutsideText(listOf(context.url.takeIf { it.isNotBlank() }?.let { "网址：$it" }.orEmpty(), context.text.trim()).filter { it.isNotEmpty() }.joinToString("\n"))
    val gap = if (own.isEmpty()) "" else "\n\n"
    val room = MESSAGE_LIMIT - own.length - gap.length - header.length
    if (quoted.length <= room) return OutgoingMessage(own + gap + header + quoted, files)
    files.add(TextFile("screen.txt", listOf(context.url, context.text).filter { it.isNotBlank() }.joinToString("\n")))
    val note = "\n> …完整内容见附件 screen.txt。"
    val part = if (room >= SMALLEST_QUOTE) cut(quoted, room - note.length) + note else note.trim()
    return OutgoingMessage(own + gap + header + part, files)
}

private fun cut(text: String, limit: Int) = text.take(limit.coerceAtLeast(0)).dropLastWhile { it.isHighSurrogate() }

internal data class ReadMessage(val text: String, val attached: List<String>, val automatic: Boolean = false)

internal fun readMessage(content: String, own: Boolean): ReadMessage {
    if (own) AUTOMATIC.find(content)?.let { return ReadMessage("${it.groupValues[1]}：${content.substring(it.range.last + 1).trim()}", emptyList(), true) }
    val lines = content.removePrefix("[Alook 快聊]\n").split('\n')
    val titles = lines.mapNotNull { SECTION.matchEntire(it)?.groupValues?.get(1) }
    val text = lines.takeWhile { !SECTION.matches(it) }.joinToString("\n").trim()
    return ReadMessage(text, titles)
}

internal enum class ScreenSpeaker { ME, BOT, AUTOMATIC }
internal data class ScreenLine(val seq: Long, val speaker: ScreenSpeaker, val text: String, val attached: String = "")

internal fun conversationLines(reply: JSONObject, owner: String): List<ScreenLine> {
    val messages = reply.getJSONArray("messages")
    return (0 until messages.length()).map { messages.getJSONObject(it) }
        .filter { it.optString("type") != "system" && it.isNull("deletedAt") }
        .mapNotNull { message ->
            val own = message.optString("authorId") == owner
            val read = readMessage(if (message.isNull("content")) "" else message.optString("content"), own)
            val files = message.optJSONArray("attachments")?.length() ?: 0
            val attached = (read.attached.map { it.removePrefix("整理成笔记 · ").let { title -> if (title.startsWith("note_")) "整理成笔记" else title } } +
                listOfNotNull("附件 $files 个".takeIf { files > 0 })).joinToString("\n")
            val speaker = when { read.automatic -> ScreenSpeaker.AUTOMATIC; own -> ScreenSpeaker.ME; else -> ScreenSpeaker.BOT }
            ScreenLine(message.getLong("seq"), speaker, if (own) read.text else plainMarkdown(read.text), attached)
                .takeIf { it.text.isNotEmpty() || it.attached.isNotEmpty() }
        }.sortedBy { it.seq }
}

internal fun plainMarkdown(text: String): String = text
    .replace(Regex("(?m)^```.*$\\n?"), "")
    .replace(Regex("(?m)^#{1,6} +"), "")
    .replace(Regex("\\[([^\\]\\n]+)]\\((https?://[^)\\s]+)\\)"), "$1 $2")
    .replace(Regex("\\*\\*([^*\\n]+)\\*\\*"), "$1")
    .replace(Regex("`([^`\\n]+)`"), "$1")
    .replace(Regex("(?m)^(\\s*)[-*] +"), "$1• ")
    .trim()
