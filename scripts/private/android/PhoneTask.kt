package ai.alook.android

internal object PhoneTask {
    private val device = Regex("手机|安卓|Android|K70", RegexOption.IGNORE_CASE)
    private val gesture = Regex("tap( [0-9]{1,4}){2}|swipe( [0-9]{1,4}){4}")

    fun starts(owner: String, author: String, seq: Long, after: Long, body: String) =
        owner.isNotBlank() && author == owner && seq > after && body.isNotBlank() &&
            (body.startsWith("[手机任务]") || device.containsMatchIn(body)) &&
            !body.startsWith("[Alook") && !body.startsWith("Alook 手机") && !body.startsWith("手机窗口原图")

    fun response(bot: String, author: String, seq: Long, after: Long, marker: String, text: String): String? =
        if (bot.isNotBlank() && author==bot && seq>after && text.startsWith("$marker "))
            text.substringAfter(' ') else null

    fun action(line: String, width: Int, height: Int, left: Int, top: Int): String? {
        if (line in listOf("done","skip","home","back")) return line
        if (!gesture.matches(line) || width<=0 || height<=0) return null
        val parts = line.split(' ')
        val coords = parts.drop(1).mapIndexed { i, number ->
            val value = number.toInt()
            if (value !in 0..999) return null
            if (i%2==0) left + width*value/1000 else top + height*value/1000
        }
        return parts.first()+" "+coords.joinToString(" ")
    }
}
