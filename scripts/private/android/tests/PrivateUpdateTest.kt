package ai.alook.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.InputStream

class PrivateUpdateTest {
    @Test fun countsWhatHasArrived() {
        val task = UpdateDownload(140, "")
        assertEquals(0, task.percent)
        val sent = ByteArray(300_000) { it.toByte() }
        task.total = sent.size.toLong()
        val seen = mutableListOf<Int>()
        val kept = ByteArrayOutputStream()
        val source = sent.inputStream()
        assertTrue(task.copy(object : InputStream() {
            override fun read() = source.read()
            override fun read(into: ByteArray, from: Int, count: Int): Int {
                seen += task.percent
                return source.read(into, from, minOf(count, 30_000))
            }
        }, kept))
        assertArrayEquals(sent, kept.toByteArray())
        assertEquals((0..100 step 10).toList(), seen)
        assertEquals(100, task.percent)
    }

    @Test fun saysHowMuchThereIs() {
        val task = UpdateDownload(140, "").apply { total = 96_540_000; got = 41_210_000 }
        assertEquals("41.2 / 96.5 MB", task.size)
        assertEquals(42, task.percent)
    }

    @Test fun stopsWhenItIsCancelled() {
        val task = UpdateDownload(140, "").apply { total = 1_000_000 }
        val endless = object : InputStream() {
            override fun read() = 0
            override fun read(into: ByteArray, from: Int, count: Int): Int {
                if (task.got > 200_000) task.stopped = true
                return count
            }
        }
        assertFalse(task.copy(endless, ByteArrayOutputStream()))
        assertTrue(task.got < 400_000)
    }
}
