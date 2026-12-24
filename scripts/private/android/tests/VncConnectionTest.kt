package ai.alook.android

import java.io.DataInputStream
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class VncConnectionTest {
    private val challenge = ByteArray(16) { it.toByte() }
    private val response = "b866924125c8eebb9debc1db61c538e2".chunked(2).map { it.toInt(16).toByte() }.toByteArray()
    private val version = "RFB 003.008\n".toByteArray()

    @Test fun authenticatesRendersAndSendsWindowInput() = runBlocking {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { listener ->
            listener.soTimeout = 5000
            VncConnection(listener.localPort, "password").use { client ->
                val server = async(Dispatchers.IO) {
                    listener.accept().use { socket ->
                        socket.soTimeout = 5000
                        val input = DataInputStream(socket.getInputStream())
                        val output = socket.getOutputStream()
                        fun read(size: Int) = ByteArray(size).also(input::readFully)
                        output.write(version + byteArrayOf(2, 1, 2))
                        assertArrayEquals(version, read(12))
                        assertEquals(2, input.readUnsignedByte())
                        output.write(challenge)
                        assertArrayEquals(response, read(16))
                        output.write(ByteArray(4))
                        assertEquals(1, input.readUnsignedByte())
                        output.write(byteArrayOf(0, 2, 0, 2) + ByteArray(20))
                        assertArrayEquals(byteArrayOf(0, 0, 0, 0, 32, 24, 0, 1, 0, -1, 0, -1, 0, -1, 16, 8, 0, 0, 0, 0), read(20))
                        assertEquals(0x0200, input.readUnsignedShort())
                        assertEquals(listOf(1, 0, -223, -224), List(input.readUnsignedShort()) { input.readInt() })
                        assertArrayEquals(byteArrayOf(3, 0, 0, 0, 0, 0, 0, 2, 0, 2), read(10))
                        output.write(byteArrayOf(0, 0, 0, 2, 0, 0, 0, 0, 0, 2, 0, 1, 0, 0, 0, 0) +
                            byteArrayOf(0, 0, -1, 0, 0, -1, 0, 0) +
                            byteArrayOf(0, 0, 0, 1, 0, 2, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0))
                        val events = mutableListOf<List<Int>>()
                        var updates = 0
                        repeat(11) {
                            when (val type = input.readUnsignedByte()) {
                                3 -> {
                                    assertArrayEquals(byteArrayOf(1, 0, 0, 0, 0, 0, 2, 0, 2), read(9))
                                    updates++
                                }
                                4 -> {
                                    val pressed = input.readUnsignedByte()
                                    assertEquals(0, input.readUnsignedShort())
                                    events += listOf(type, pressed, input.readInt())
                                }
                                5 -> events += listOf(type, input.readUnsignedByte(), input.readUnsignedShort(), input.readUnsignedShort())
                                else -> fail("Unexpected RFB message $type")
                            }
                        }
                        assertEquals(1, updates)
                        assertEquals(listOf(
                            listOf(5, 1, 1, 0), listOf(5, 0, 1, 0),
                            listOf(4, 1, 0xffe3), listOf(4, 1, 'c'.code), listOf(4, 0, 'c'.code), listOf(4, 0, 0xffe3),
                            listOf(4, 1, 0x01004e2d), listOf(4, 0, 0x01004e2d), listOf(4, 1, 0xff0d), listOf(4, 0, 0xff0d),
                        ), events)
                        client.close()
                        assertEquals(-1, input.read())
                    }
                }
                try {
                    client.run { width, height, pixels ->
                        assertEquals(2, width)
                        assertEquals(2, height)
                        assertArrayEquals(intArrayOf(0xffff0000.toInt(), 0xff00ff00.toInt(), 0xffff0000.toInt(), 0xff00ff00.toInt()), pixels)
                        client.pointer(1, 0, 1)
                        client.pointer(1, 0, 0)
                        client.key('c'.code, listOf(0xffe3))
                        client.type("中\n")
                    }
                    fail("Closing the viewer should release the read")
                } catch (_: SocketException) {
                    server.await()
                }
            }
        }
    }

    @Test fun doesNotAcceptUnauthenticatedServer() {
        val input = DataInputStream((version + byteArrayOf(1, 1)).inputStream())
        val sent = mutableListOf<ByteArray>()
        val protocol = RfbProtocol(input, { sent += it }, { _, _, _ -> fail("Unexpected frame") }, {})
        assertThrows(IOException::class.java) { protocol.run { error("Unexpected authentication challenge") } }
        assertArrayEquals(version, sent.single())
    }

    @Test fun rejectsOversizedFramebufferBeforeRequestingPixels() {
        val input = DataInputStream((version + byteArrayOf(1, 2) + challenge + ByteArray(4) + byteArrayOf(0x10, 0, 0x10, 0)).inputStream())
        val sent = mutableListOf<ByteArray>()
        val protocol = RfbProtocol(input, { sent += it }, { _, _, _ -> fail("Unexpected frame") }, {})
        val error = assertThrows(IOException::class.java) { protocol.run { response } }
        assertTrue(error.message.orEmpty().contains("分辨率"))
        assertArrayEquals(byteArrayOf(1), sent.last())
    }
}
