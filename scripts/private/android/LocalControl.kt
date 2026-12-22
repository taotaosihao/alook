package ai.alook.android

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.*
import android.content.res.Configuration
import android.graphics.Path
import android.os.Build
import android.net.Uri
import android.view.Display
import android.view.accessibility.*
import kotlinx.coroutines.*
import org.json.JSONObject

class LocalControl : AccessibilityService() {
    companion object {
        @Volatile var connected: LocalControl? = null
            private set
    }
    private val scope = MainScope()
    private var ball: ScreenBall? = null
    private var listener: Job? = null
    private var listenerReady: CompletableDeferred<Unit>? = null
    private var task: String? = null
    private var generation = 0L
    private var listeningBot = ""
    internal fun isListeningToBot(bot: String) = listener?.isActive == true && listeningBot == bot
    var foregroundActivity = ""
        private set
    private val calls = PhoneCalls()
    var listeningTo = ""
        private set
    override fun onServiceConnected() {
        connected = this; ScreenChats.forContext(this); updateBall()
    }
    internal fun updateBall() {
        ball?.close(); ball = null
        if (PhoneControlHost.screenBallEnabled(this)) ball = ScreenBall(this).also { it.show() }
    }
    internal fun rootOn(displayId: Int): AccessibilityNodeInfo? {
        check(connected === this) { "accessibility_off" }; clearCache()
        if (displayId == Display.DEFAULT_DISPLAY) return rootInActiveWindow?.takeIf { it.window?.displayId == displayId }
        return windowsOnAllDisplays[displayId]?.firstOrNull { it.type == AccessibilityWindowInfo.TYPE_APPLICATION && (it.isActive || it.isFocused) }?.root
    }
    override fun onConfigurationChanged(config: Configuration) { super.onConfigurationChanged(config); ball?.place() }
    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event != null) {
            if (event.displayId == Display.DEFAULT_DISPLAY && event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) foregroundActivity = event.className?.toString().orEmpty()
            PhoneEvents.appWindowChanged(this, event)
        }
    }
    override fun onInterrupt() = stopListening()
    override fun onDestroy() {
        stopListening(); scope.cancel(); ball?.close(); ball = null; PhoneEvents.appWindowUnavailable()
        if (connected === this) connected = null
        super.onDestroy()
    }
    fun stopSession() {
        task = null; PhoneConfirmation.pending.value?.answer?.complete(false)
        ScreenChats.status.value?.takeIf { it.phase in setOf(ScreenTaskPhase.Running, ScreenTaskPhase.Approval, ScreenTaskPhase.Waiting) }?.let { ScreenChats.status.value = it.copy(phase = ScreenTaskPhase.Stopped) }
    }
    fun stopListening() {
        generation++; stopSession(); listenerReady?.cancel(); listenerReady = null; listener?.cancel(); listener = null; listeningTo = ""; listeningBot = ""
        stopService(Intent(this, PhoneControlService::class.java))
    }
    private suspend fun request(api: PersonalApi, route: String, body: JSONObject? = null) = withContext(Dispatchers.IO) { api.request(route, body) }
    private fun rows(result: JSONObject): List<JSONObject> {
        val list = result.getJSONArray("messages")
        return (0 until list.length()).map { list.getJSONObject(it) }.sortedBy { it.getLong("seq") }
    }
    internal fun listen(api: PersonalApi, bot: String, name: String) {
        listenerReady?.cancel(); listenerReady = null; listener?.cancel(); stopSession(); val epoch = ++generation; requirePhoneUnlocked(this)
        if (!PhoneControlService.canNotify(this)) { android.widget.Toast.makeText(this, "先允许通知，才能提供一键停止控制", android.widget.Toast.LENGTH_LONG).show(); return }
        val owner = AndroidMachine.owner
        check(owner.isNotBlank() && AndroidMachine.authorized())
        startForegroundService(Intent(this, PhoneControlService::class.java))
        listeningTo = name; listeningBot = bot
        val ready = CompletableDeferred<Unit>()
        listenerReady = ready
        listener = scope.launch {
            try {
                val bots = withContext(Dispatchers.IO) { ScreenChats.ownBots(api) }
                check(bots.any { it.getString("id") == bot })
                val dm = request(api, "channels", JSONObject().put("type", "dm").put("userId", bot))
                val route = "channels/" + Uri.encode(dm.getJSONObject("conversation").getString("id"))
                val initial = rows(request(api, "$route/messages?window=tail&limit=50"))
                var cursor = initial.lastOrNull()?.let { it.getString("createdAt") + "|" + it.getString("id") } ?: "1970-01-01T00:00:00.000Z|0"
                var seq = initial.lastOrNull()?.getLong("seq") ?: 0L
                ready.complete(Unit)
                while (isActive && AndroidMachine.owner == owner && AndroidMachine.authorized()) {
                    requirePhoneUnlocked(this@LocalControl)
                    val batch = try { rows(request(api, "$route/messages?window=after&cursor=${Uri.encode(cursor)}&limit=50")) }
                        catch (e: CancellationException) { throw e }
                        catch (_: Exception) { delay(3000); continue }
                    for (row in batch) {
                        val previous = seq
                        seq = maxOf(seq, row.getLong("seq"))
                        cursor = row.getString("createdAt") + "|" + row.getString("id")
                        val body = row.optString("content").trim()
                        val author = row.optString("authorId")
                        if (author == owner && body in listOf("停止手机操作", "停止", "取消")) { stopListening(); return@launch }
                        if (PhoneTask.starts(owner, author, row.getLong("seq"), previous, body)) {
                            task = java.util.UUID.randomUUID().toString()
                            ScreenChats.status.value = ScreenTaskStatus(bot, route, ScreenTaskPhase.Running)
                            request(api, "$route/messages", JSONObject().put("content", "[Alook 手机工具] 用户任务：$body\n本次 marker=$task。只接受本助手在本私聊发送的一行：$task {\"callId\":\"唯一ID\",\"tool\":\"screen_read\",\"arguments\":{}}。每次调用等待带该 callId 的回执后再调用；先读节点，再用返回节点ID操作。完成回复 $task {\"callId\":\"唯一ID\",\"tool\":\"done\"}。工具：screen_read、click、input、scroll、swipe、back、wait、screenshot、screen_key、screen_set_wheel、app_list、app_info、app_start、app_open_link、app_send_intent、share_to_app、app_guide、app_note、file_list/stat/read/search/write、archive_create/extract、notification_read/reply/open/dismiss、battery、device_status、media_control、system_panel、browser_open、browser_read。仅报告实际回执，不重复不确定动作。"))
                        }
                        val marker = task ?: continue
                        val line = PhoneTask.response(bot, author, row.getLong("seq"), previous, marker, body) ?: continue
                        val command = runCatching { JSONObject(line) }.getOrNull() ?: continue
                        val callId = command.optString("callId")
                        if (callId.isBlank() || callId.length > 128) continue
                        val result = if (!calls.accept(callId)) JSONObject().put("error", "result_unknown") else if (command.optString("tool") == "done") {
                            task = null; ScreenChats.status.value = ScreenTaskStatus(bot, route, ScreenTaskPhase.Done); JSONObject().put("done", true)
                        } else {
                            val tools = PhoneControlService.current?.tools
                            if (tools == null) JSONObject().put("error", "control_unavailable") else tools.call(command)
                        }
                        if (isActive) {
                            val attachments = org.json.JSONArray()
                            suspend fun attach(name: String, type: String, bytes: ByteArray) {
                                val uploaded = withContext(Dispatchers.IO) { api.request("$route/attachments", multipart = "Content-Disposition: form-data; name=\"file\"; filename=\"$name\"\r\nContent-Type: $type", file = bytes) }
                                attachments.put(uploaded.getString("id"))
                            }
                            result.optString("imageBase64").takeIf { it.isNotEmpty() }?.let { data ->
                                attach("screen.jpg", "image/jpeg", android.util.Base64.decode(data, android.util.Base64.DEFAULT)); result.remove("imageBase64")
                            }
                            var envelope = JSONObject().put("callId", callId).put("result", result)
                            if (envelope.toString().length > 3500) {
                                attach("tool-result.json", "application/json", envelope.toString().toByteArray())
                                envelope = JSONObject().put("callId", callId).put("result", "完整 JSON 回执见附件 tool-result.json；不要重放该调用")
                            }
                            request(api, "$route/messages", JSONObject().put("content", "[Alook 手机回执] $envelope").apply { if (attachments.length() > 0) put("attachments", attachments) })
                        }
                    }
                    if (batch.size < 50) delay(1500)
                }
            } finally { ready.cancel(); if (generation == epoch) { stopSession(); listeningTo = ""; listeningBot = ""; listener = null; stopService(Intent(this@LocalControl, PhoneControlService::class.java)) } }
        }
    }
    internal fun begin(command: String, api: PersonalApi? = null, bot: String = "", name: String = "", source: String? = null) {
        requirePhoneUnlocked(this)
        if (api != null) {
            if (!isListeningToBot(bot)) listen(api, bot, name)
            val ready = listenerReady ?: return
            val epoch = generation
            val owner = AndroidMachine.owner
            scope.launch {
                ready.await()
                if (generation != epoch || !isListeningToBot(bot) || AndroidMachine.owner != owner || !AndroidMachine.authorized()) return@launch
                requirePhoneUnlocked(this@LocalControl)
                withContext(Dispatchers.IO) { ScreenChats.send(api, bot, "[手机任务] $command") }
            }
            return
        }
        scope.launch {
            val parts = command.split(' ')
            when (parts.first()) {
                "back" -> performGlobalAction(GLOBAL_ACTION_BACK)
                "home" -> performGlobalAction(GLOBAL_ACTION_HOME)
                "tap", "swipe" -> {
                    val values = parts.drop(1).map { it.toFloat() }
                    require(values.all { it >= 0 })
                    val path = Path().apply { moveTo(values[0], values[1]); if (values.size == 4) lineTo(values[2], values[3]) }
                    dispatchGesture(GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, 0, if (values.size == 4) 350 else 55)).build(), null, null)
                }
                "screenshot" -> if (Build.VERSION.SDK_INT >= 34) rootInActiveWindow?.let { root ->
                    val bytes = windowJpeg(this@LocalControl, root.windowId)
                    ScreenChats.openScreenChat(ScreenCapture(root.packageName.toString(), "", bytes, true))
                }
            }
        }
    }
}
