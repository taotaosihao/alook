package ai.alook.android

import android.annotation.SuppressLint
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.DataInputStream
import java.net.InetSocketAddress
import java.net.Socket
import javax.crypto.Cipher
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal class VncConnection(private val port: Int, private val password: String) : Closeable {
    private val socket = Socket()
    private val events = Channel<ByteArray>(128)

    suspend fun run(frame: (Int, Int, IntArray) -> Unit): Unit = withContext(Dispatchers.IO) {
        socket.use {
            socket.connect(InetSocketAddress("127.0.0.1", port), 5000)
            socket.tcpNoDelay = true
            socket.soTimeout = 10000
            val input = DataInputStream(socket.getInputStream().buffered())
            val output = socket.getOutputStream()
            fun write(bytes: ByteArray) = synchronized(output) { output.write(bytes) }
            val writer = launch {
                try {
                    for (bytes in events) write(bytes)
                } finally {
                    socket.close()
                }
            }
            try {
                var receivedFrame = false
                RfbProtocol(input, ::write, { width, height, pixels ->
                    receivedFrame = true
                    frame(width, height, pixels)
                }, { idle -> socket.soTimeout = if (receivedFrame && idle) 0 else 10000 })
                    .run { challenge -> response(password, challenge) }
            } finally {
                socket.close()
                writer.cancel()
            }
        }
    }

    fun pointer(x: Int, y: Int, buttons: Int) = enqueue(RfbProtocol.pointer(x, y, buttons))

    fun key(code: Int, modifiers: List<Int> = emptyList()) {
        val bytes = ByteArrayOutputStream()
        modifiers.forEach { bytes.write(RfbProtocol.key(it, true)) }
        bytes.write(RfbProtocol.key(code, true))
        bytes.write(RfbProtocol.key(code, false))
        modifiers.asReversed().forEach { bytes.write(RfbProtocol.key(it, false)) }
        enqueue(bytes.toByteArray())
    }

    fun type(text: String) {
        val bytes = ByteArrayOutputStream()
        text.codePoints().forEach { code ->
            val key = RfbProtocol.textKey(code)
            bytes.write(RfbProtocol.key(key, true))
            bytes.write(RfbProtocol.key(key, false))
        }
        if (bytes.size() > 0) enqueue(bytes.toByteArray())
    }

    private fun enqueue(bytes: ByteArray) {
        if (events.trySend(bytes).isFailure) close()
    }

    override fun close() {
        events.cancel()
        socket.close()
    }

    companion object {
        @SuppressLint("GetInstance")
        private fun response(password: String, challenge: ByteArray): ByteArray {
            require(password.length == 8 && password.all { it.code in 32..126 } && challenge.size == 16)
            val key = ByteArray(8) { (Integer.reverse(password[it].code) ushr 24).toByte() }
            return Cipher.getInstance("DES/ECB/NoPadding").apply {
                init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "DES"))
            }.doFinal(challenge)
        }
    }
}
