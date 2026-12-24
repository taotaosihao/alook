package ai.alook.android

import java.io.DataInputStream
import java.io.IOException

internal class RfbProtocol(
    private val input: DataInputStream,
    private val send: (ByteArray) -> Unit,
    private val frame: (Int, Int, IntArray) -> Unit,
    private val waiting: (Boolean) -> Unit,
) {
    private var width = 0
    private var height = 0
    private var pixels = IntArray(0)

    fun run(response: (ByteArray) -> ByteArray): Nothing {
        val version = read(12)
        if (version.toString(Charsets.US_ASCII) !in listOf("RFB 003.008\n", "RFB 003.007\n")) {
            throw IOException("不支持此 VNC 协议版本")
        }
        send(version)
        if (2.toByte() !in read(input.readUnsignedByte())) throw IOException("Linux 窗口未提供 VNC 认证")
        send(byteArrayOf(2))
        send(response(read(16)))
        if (input.readInt() != 0) throw IOException("Linux 窗口认证失败")
        send(byteArrayOf(1))
        resize(input.readUnsignedShort(), input.readUnsignedShort())
        read(16)
        read(input.readInt().bounded(4096))
        send(byteArrayOf(0, 0, 0, 0, 32, 24, 0, 1, 0, -1, 0, -1, 0, -1, 16, 8, 0, 0, 0, 0))
        val encodings = listOf(1, 0, -223, -224)
        send(byteArrayOf(2, 0) + be16(encodings.size) + encodings.flatMap { be32(it).asList() }.toByteArray())
        request(incremental = false)
        while (true) {
            waiting(true)
            val type = input.readUnsignedByte()
            waiting(false)
            when (type) {
                0 -> request(incremental = update())
                2 -> Unit
                3 -> {
                    read(3)
                    read(input.readInt().bounded(1 shl 20))
                }
                else -> throw IOException("不支持此 VNC 消息")
            }
        }
    }

    private fun read(size: Int) = ByteArray(size).also(input::readFully)

    private fun Int.bounded(limit: Int): Int {
        if (this !in 0..limit) throw IOException("VNC 数据超出大小限制")
        return this
    }

    private fun resize(w: Int, h: Int) {
        if (w !in 1..4096 || h !in 1..4096 || w * h > 2 * 1024 * 1024) {
            throw IOException("Linux 窗口分辨率超出限制")
        }
        width = w
        height = h
        pixels = IntArray(w * h)
    }

    private fun request(incremental: Boolean) {
        send(byteArrayOf(3, if (incremental) 1 else 0, 0, 0, 0, 0) + be16(width) + be16(height))
    }

    private fun checkRectangle(x: Int, y: Int, w: Int, h: Int) {
        if (w == 0 || h == 0 || x + w > width || y + h > height) {
            throw IOException("VNC 图像区域超出窗口")
        }
    }

    private fun update(): Boolean {
        input.readUnsignedByte()
        val count = input.readUnsignedShort()
        var resized = false
        var painted = false
        for (index in 0 until count) {
            val x = input.readUnsignedShort()
            val y = input.readUnsignedShort()
            val w = input.readUnsignedShort()
            val h = input.readUnsignedShort()
            val encoding = input.readInt()
            if (encoding == -224) break
            if (encoding == -223) {
                resize(w, h)
                resized = true
                painted = false
                continue
            }
            checkRectangle(x, y, w, h)
            when (encoding) {
                0 -> raw(x, y, w, h)
                1 -> copy(x, y, w, h)
                else -> throw IOException("不支持此 VNC 图像编码")
            }
            painted = true
        }
        if (painted) frame(width, height, pixels.copyOf())
        return !resized
    }

    private fun raw(x: Int, y: Int, w: Int, h: Int) {
        val bytes = ByteArray(w * 4)
        for (row in 0 until h) {
            input.readFully(bytes)
            val offset = (y + row) * width + x
            for (column in 0 until w) {
                val blue = bytes[column * 4].toInt() and 255
                val green = bytes[column * 4 + 1].toInt() and 255
                val red = bytes[column * 4 + 2].toInt() and 255
                pixels[offset + column] = 0xff000000.toInt() or (red shl 16) or (green shl 8) or blue
            }
        }
    }

    private fun copy(x: Int, y: Int, w: Int, h: Int) {
        val sourceX = input.readUnsignedShort()
        val sourceY = input.readUnsignedShort()
        checkRectangle(sourceX, sourceY, w, h)
        val rows = if (sourceY < y) h - 1 downTo 0 else 0 until h
        for (row in rows) {
            val source = (sourceY + row) * width + sourceX
            pixels.copyInto(pixels, (y + row) * width + x, source, source + w)
        }
    }

    companion object {
        private fun be16(n: Int) = byteArrayOf((n ushr 8).toByte(), n.toByte())
        private fun be32(n: Int) = byteArrayOf((n ushr 24).toByte(), (n ushr 16).toByte(), (n ushr 8).toByte(), n.toByte())
        fun pointer(x: Int, y: Int, buttons: Int) = byteArrayOf(5, buttons.toByte()) + be16(x) + be16(y)
        fun key(code: Int, down: Boolean) = byteArrayOf(4, if (down) 1 else 0, 0, 0) + be32(code)
        fun textKey(code: Int): Int = when (code) {
            9 -> 0xff09
            10, 13 -> 0xff0d
            in 32..126, in 160..255 -> code
            else -> 0x01000000 or code
        }
    }
}
