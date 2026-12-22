package ai.alook.android

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.widget.Toast
import okhttp3.*
import org.json.JSONArray
import org.json.JSONObject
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
    private var socket: WebSocket? = null
    private var connecting = false
    @Volatile private var connectedToServer = false
    @Volatile private var login: PersonalApi? = null
    @Volatile var owner = ""
        private set
    var status = "未连接"
        private set
    var machineId = ""
        private set

    fun authorized() = owner.isNotEmpty() && login?.current() == true
    fun online() = connectedToServer && authorized()

    fun unauthorized(expectedSocket: WebSocket? = socket) {
        main.post {
            if (socket !== expectedSocket) return@post
            connectedToServer = false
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

    fun resume(context: Context, enroll: Boolean = false) {
        val app = context.applicationContext
        val prefs = app.getSharedPreferences(keyName,Context.MODE_PRIVATE)
        if (connecting || online()) return
        if (prefs.all.isEmpty() && !enroll) return
        connectedToServer = false
        socket?.cancel()
        socket = null
        val api = PersonalApi()
        if (!api.current()) {
            owner = ""
            login = null
            LocalControl.connected?.stopListening()
            status = "请先登录"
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
                    check(issued.getString("ownerUserId")==user)
                    check(prefs.edit().putString(slot,credential(issued.toString(),true)).commit())
                    issued
                }
                val id = identity.getString("machineId")
                val request = Request.Builder().url("wss://agents.gewulogic.com/api/ws/community-daemon")
                    .header("Authorization","Bearer "+identity.getString("credential")).build()
                main.post {
                    connecting = false
                    if (!api.current()) { status = "登录已变化"; return@post }
                    machineId = id
                    socket = client.newWebSocket(request,object: WebSocketListener() {
                        override fun onOpen(webSocket: WebSocket, response: Response) {
                            main.post {
                                if (socket !== webSocket || !api.current()) { webSocket.cancel(); return@post }
                                val ready = metadata().put("type","ready").put("capabilities",JSONArray().put("control-heartbeat-v1"))
                                if (!webSocket.send(ready.toString())) { webSocket.cancel(); return@post }
                                connectedToServer = true
                                login = api
                                owner = user
                                status = "已连接"
                                if (enroll) Toast.makeText(app,"Android Machine 已连接",Toast.LENGTH_SHORT).show()
                            }
                        }
                        override fun onMessage(webSocket: WebSocket, text: String) {
                            val msg = runCatching { JSONObject(text) }.getOrNull() ?: return
                            if (!api.current() || msg.optString("type")=="error") { unauthorized(webSocket); return }
                            if (msg.optString("type")=="machine:heartbeat")
                                webSocket.send(JSONObject().put("type","machine_heartbeat_ack").put("nonce",msg.optString("nonce")).toString())
                        }
                        private fun lost(ws: WebSocket, retry: Boolean) {
                            main.post {
                                if (socket !== ws) return@post
                                socket = null
                                connectedToServer = false
                                if (!retry || !api.current()) {
                                    owner = ""
                                    login = null
                                    LocalControl.connected?.stopListening()
                                }
                                status = if (retry) "连接已断开" else "授权已失效，请在设备列表移除旧绑定后重新连接"
                                if (retry) main.postDelayed({ resume(app) },15000)
                            }
                        }
                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(1000,null) }
                        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = lost(webSocket,code<4000)
                        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) =
                            lost(webSocket,response?.code !in listOf(401,403))
                    })
                }
            } catch (_: Exception) {
                main.post {
                    connecting = false
                    status = "连接失败，请核对登录和设备绑定"
                    if (enroll) Toast.makeText(app,status,Toast.LENGTH_LONG).show()
                }
            }
        }.start()
    }
}
