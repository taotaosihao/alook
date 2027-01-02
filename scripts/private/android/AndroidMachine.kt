package ai.alook.android

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.widget.Toast
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.security.KeyStore
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal object AndroidMachine {
    private const val keyName = "alook.android.machine"
    private val main = Handler(Looper.getMainLooper())
    private val client by lazy { OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .pingInterval(25,TimeUnit.SECONDS).build() }
    @Volatile private var socket: WebSocket? = null
    @Volatile private var connecting = false
    private var retry: Runnable? = null
    private var retryDelayMs = 15_000L
    private var appContext: Context? = null
    private var networkRegistered = false
    @Volatile private var connectedToServer = false
    @Volatile private var login: PersonalApi? = null
    @Volatile private var runtime: ((String) -> Unit)? = null
    private val fileSession = MutableStateFlow<DeviceFileSession?>(null)
    val deviceFiles = fileSession.asStateFlow()
    @Volatile var owner = ""
        private set
    var status = "未连接"
        private set
    @Volatile var machineId = ""
        private set

    fun authorized() = owner.isNotEmpty() && login?.current() == true
    fun online() = connectedToServer && authorized()
    /** Whether a connection is on its way. Only known for sure on the main thread. */
    fun connects() = connecting || retry != null || (socket != null && !connectedToServer)
    fun hasPairing(context: Context): Boolean =
        context.applicationContext.getSharedPreferences(keyName, Context.MODE_PRIVATE).all.isNotEmpty()

    class DeviceFileSession(
        val machineId: String,
        private val ownerId: String,
        private val connection: WebSocket,
        private val api: PersonalApi,
        internal val bearer: String,
    ) {
        private fun connected() = fileSession.value === this && connectedToServer && socket === connection &&
            owner == ownerId && AndroidMachine.machineId == machineId

        fun current() = connected() && api.current()

        fun requireCurrent() {
            check(current()) { "device_file_pairing_required" }
        }

        fun <T> request(route: String, upload: File? = null, checkActive: () -> Unit, delete: Boolean = false, progress: (Long) -> Unit = {}, read: (InputStream) -> T): T {
            checkActive()
            requireCurrent()
            return try {
                api.requestDeviceFile(route, bearer, upload, {
                    checkActive()
                    check(connected()) { "device_file_pairing_required" }
                }, delete, progress) { input ->
                    requireCurrent()
                    read(input)
                }
            } catch (error: DeviceFileHttpException) {
                if (error.status == 401) unauthorized(connection)
                throw error
            }
        }
    }

    var previewConnection: Any? = null
        private set

    private fun endPreview() {
        runtime = null
        previewConnection = null
        PhoneControlService.current?.takeIf { it.preview.sharing }?.sharePreview(false)
    }

    /** One pending attempt at most; the delay grows to two minutes while the server stays unreachable. */
    private fun scheduleRetry(app: Context) {
        retry?.let(main::removeCallbacks)
        retry = Runnable { retry = null; resume(app) }.also { main.postDelayed(it, retryDelayMs) }
        retryDelayMs = (retryDelayMs * 2).coerceAtMost(120_000L)
    }

    private fun ensureNetworkWatch(app: Context) {
        appContext = app
        if (networkRegistered) return
        runCatching {
            app.getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) = retryNow()
            })
            networkRegistered = true
        }
    }

    /** The network is back, so the pending attempt need not wait. */
    fun retryNow() {
        main.post {
            val pending = retry
            if (pending != null) {
                main.removeCallbacks(pending)
                retryDelayMs = 15_000L
                pending.run()
                return@post
            }
            val app = appContext ?: return@post
            if (!connecting && !online() && hasPairing(app)) {
                retryDelayMs = 15_000L
                resume(app)
            }
        }
    }

    fun unauthorized(expectedSocket: WebSocket? = socket) {
        main.post {
            if (socket !== expectedSocket) return@post
            endPreview()
            connectedToServer = false
            fileSession.value = null
            connecting = false
            owner = ""
            login = null
            val previous = socket
            socket = null
            previous?.cancel()
            LocalControl.connected?.stopListening()
            status = "授权已失效，请重新登录并连接本机"
        }
    }

    private fun credential(value: String, encrypt: Boolean): String {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val key = store.getKey(keyName, null) as? SecretKey ?: KeyGenerator.getInstance("AES","AndroidKeyStore").run {
            check(encrypt)
            init(KeyGenParameterSpec.Builder(keyName,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes("GCM").setEncryptionPaddings("NoPadding").build())
            generateKey()
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        if (encrypt) {
            cipher.init(Cipher.ENCRYPT_MODE,key)
            return Base64.encodeToString(cipher.iv + cipher.doFinal(value.toByteArray()),Base64.NO_WRAP)
        }
        val raw = Base64.decode(value,Base64.NO_WRAP)
        cipher.init(Cipher.DECRYPT_MODE,key,GCMParameterSpec(128,raw,0,12))
        return String(cipher.doFinal(raw,12,raw.size-12))
    }

    private fun metadata() = JSONObject().put("hostname","Android · ${Build.MODEL}")
        .put("platform","android").put("arch","arm64").put("osRelease",Build.VERSION.RELEASE)
        .put("daemonVersion",BuildConfig.VERSION_NAME).put("runtimeReport",JSONArray())

    private fun phoneReady() = metadata().put("type", "ready")
        .put("capabilities", JSONArray().put("control-heartbeat-v1").put("phone-preview-v1").put("phone-control-v1"))

    fun sendRuntime(session: DeviceFileSession, frame: JSONObject, receive: (String) -> Unit): Boolean {
        if (!session.current()) return false
        if (frame.optString("type") == "ready") {
            val capabilities = frame.getJSONArray("capabilities")
            capabilities.put("phone-preview-v1")
            capabilities.put("phone-control-v1")
            frame.put("platform", "android").put("hostname", "Android · ${Build.MODEL}")
            runtime = receive
        }
        return socket?.send(frame.toString()) == true
    }

    fun detachRuntime(session: DeviceFileSession, receive: (String) -> Unit) {
        if (runtime !== receive) return
        runtime = null
        if (session.current()) socket?.send(phoneReady().toString())
    }

    fun resume(context: Context, enroll: Boolean = false) {
        val app = context.applicationContext
        ensureNetworkWatch(app)
        val prefs = app.getSharedPreferences(keyName,Context.MODE_PRIVATE)
        if (connecting || online()) return
        if (prefs.all.isEmpty() && !enroll) return
        endPreview()
        connectedToServer = false
        fileSession.value = null
        socket?.cancel()
        socket = null
        val api = PersonalApi().bindSession()
        if (api == null) {
            owner = ""
            login = null
            LocalControl.connected?.stopListening()
            status = "请先登录"
            if (!enroll && prefs.all.isNotEmpty()) scheduleRetry(app)
            return
        }
        connecting = true
        status = "连接中"
        Thread {
            try {
                val user = api.request("account").getJSONObject("user").getString("id")
                if (owner.isNotEmpty() && owner != user) {
                    main.post { LocalControl.connected?.stopListening() }
                    owner = ""
                    login = null
                }
                val slot = "machine"
                val savedText = prefs.getString(slot, null) ?: prefs.getString("machine.$user", null)?.also {
                    check(prefs.edit().putString(slot, it).remove("machine.$user").commit())
                }
                val saved = savedText?.let { JSONObject(credential(it, false)) }
                val list = api.request("machines").getJSONArray("machines")
                val bound = saved?.takeIf { identity ->
                    identity.getString("ownerUserId")==user &&
                        (0 until list.length()).any { list.getJSONObject(it).getString("id")==identity.getString("machineId") }
                }
                if (bound==null && !enroll) {
                    main.post { connecting = false; status = "未绑定，请连接本机" }
                    return@Thread
                }
                val identity = bound ?: run {
                    val token = api.request("machines/pair",JSONObject()).getString("tokenId")
                    val issued = api.request("daemon/activate",metadata(),pairing=token)
                    check(issued.getString("ownerUserId")==user && api.current())
                    check(prefs.edit().putString(slot,credential(issued.toString(),true)).commit())
                    issued
                }
                val id = identity.getString("machineId")
                val bearer = identity.getString("credential")
                val request = Request.Builder().url("wss://agents.gewulogic.com/api/ws/community-daemon")
                    .header("Authorization", "Bearer $bearer").build()
                main.post {
                    connecting = false
                    if (!api.current()) { status = "登录已变化"; return@post }
                    machineId = id
                    socket = client.newWebSocket(request,object: WebSocketListener() {
                        override fun onOpen(webSocket: WebSocket, response: Response) {
                            main.post {
                                if (socket !== webSocket || !api.current()) { webSocket.cancel(); return@post }
                                val ready = phoneReady()
                                if (!webSocket.send(ready.toString())) { webSocket.cancel(); return@post }
                                previewConnection = Any()
                                login = api
                                owner = user
                                connectedToServer = true
                                retryDelayMs = 15_000L
                                status = "已连接"
                                if (bearer.startsWith("cmk_")) fileSession.value = DeviceFileSession(id, user, webSocket, api, bearer)
                                if (enroll) Toast.makeText(app,"Android Machine 已连接",Toast.LENGTH_SHORT).show()
                                RuntimeService.maybeAutoStart(app, bypassCooldown = true)
                            }
                        }
                        override fun onMessage(webSocket: WebSocket, text: String) {
                            val msg = runCatching { JSONObject(text) }.getOrNull() ?: return
                            if (socket !== webSocket) return
                            if (!api.current() || msg.optString("type")=="error") { unauthorized(webSocket); return }
                            if (msg.optString("type") == "machine:phone_preview") main.post {
                                if (socket !== webSocket || !online() || owner != user || machineId != id) return@post
                                val requestId = msg.optString("requestId")
                                if (msg.optString("machineId") != id || msg.optString("ownerUserId") != user ||
                                    requestId.length != 36) return@post
                                fun reply(preview: JSONObject) {
                                    if (socket !== webSocket || !online() || owner != user || machineId != id) return
                                    val result = if (api.current()) preview else {
                                        PhoneControlService.current?.takeIf { it.preview.sharing }?.sharePreview(false)
                                        JSONObject().put("available", false)
                                    }
                                    webSocket.send(JSONObject().put("type", "machine:tunnel_res")
                                            .put("requestId", requestId).put("status", 200).put("phonePreview", result).toString())
                                }
                                val service = PhoneControlService.current
                                val display = service?.display
                                if (display == null || !api.current()) reply(JSONObject().put("available", false))
                                else service.preview.request(display, msg, ::reply)
                            }
                            else if (msg.optString("type") == "machine:phone_tool") main.post {
                                if (socket !== webSocket || !online() || owner != user || machineId != id) return@post
                                val requestId = msg.optString("requestId")
                                if (msg.optString("machineId") != id || msg.optString("ownerUserId") != user ||
                                    requestId.length != 36) return@post
                                fun replyTool(status: Int, result: JSONObject? = null, error: String? = null) {
                                    if (socket !== webSocket || !online() || owner != user || machineId != id) return
                                    val frame = JSONObject().put("type", "machine:tunnel_res")
                                        .put("requestId", requestId)
                                        .put("status", status)
                                    if (result != null) frame.put("phoneTool", JSONObject().put("result", result))
                                    if (error != null) frame.put("error", error)
                                    webSocket.send(frame.toString())
                                }
                                val control = LocalControl.connected
                                if (control == null || !control.remoteControlEnabled) {
                                    replyTool(409, error = "Remote phone control is disabled on this phone.")
                                    return@post
                                }
                                control.executePhoneTool(msg) { result ->
                                    replyTool(200, result = result)
                                }
                            }
                            else if (msg.optString("type") == "machine:device_file") main.post {
                                if (socket !== webSocket || !online() || owner != user || machineId != id) return@post
                                if (msg.optString("machineId") == id && msg.optString("ownerUserId") == user) notifyDeviceFile(app, msg)
                            }
                            else if (msg.optString("type")=="machine:heartbeat")
                                webSocket.send(JSONObject().put("type","machine_heartbeat_ack").put("nonce",msg.optString("nonce")).toString())
                            else runtime?.invoke(text)
                        }
                        private fun lost(ws: WebSocket, retry: Boolean) {
                            main.post {
                                if (socket !== ws) return@post
                                endPreview()
                                connectedToServer = false
                                fileSession.value = null
                                socket = null
                                if (!retry || !api.current()) {
                                    owner = ""
                                    login = null
                                    LocalControl.connected?.stopListening()
                                }
                                status = if (retry) "连接已断开" else "授权已失效，请在设备列表移除旧绑定后重新连接"
                                if (retry) scheduleRetry(app)
                            }
                        }
                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(1000,null) }
                        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = lost(webSocket,code<4000)
                        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) =
                            lost(webSocket,response?.code !in listOf(401,403))
                    })
                }
            } catch (error: Exception) {
                main.post {
                    connecting = false
                    status = "连接失败，请核对登录和设备绑定"
                    val refused = (error as? PersonalApiException)?.status in setOf(401, 403)
                    if (!enroll && !refused && api.current()) scheduleRetry(app)
                    if (enroll) Toast.makeText(app,status,Toast.LENGTH_LONG).show()
                }
            }
        }.start()
    }
}
