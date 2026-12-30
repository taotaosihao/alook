package ai.alook.android

import java.io.File
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.sin
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceDetectorTest {
    private val model = VoiceModel(File("src/main/assets/silero-vad-16k.bin").readBytes())

    private fun sound(samples: List<Double>) = ByteArray(samples.size * 2).also {
        samples.forEachIndexed { i, sample ->
            val value = floor(sample + 0.5).toInt()
            it[i * 2] = value.toByte()
            it[i * 2 + 1] = (value shr 8).toByte()
        }
    }

    /** A made-up voice that goes up and down, five syllables a second. */
    private val voice = sound((0 until 32_000).map { i ->
        val t = i / 16_000.0
        val turn = 2 * PI * (150 * t - 45 / (3 * PI) * cos(3 * PI * t))
        4_000 * abs(sin(5 * PI * t)) * (1 until 25).sumOf { k -> sin(k * turn) * listOf(300, 2_200, 3_000).sumOf { exp(-abs(150.0 * k - it) / 120) } }
    })

    private fun VoiceDetector.windows(sound: ByteArray) = (0 until sound.size / 1_024).map { heard(sound.copyOfRange(it * 1_024, (it + 1) * 1_024)) }

    @Test fun agreesWithTheOriginalModel() {
        val expected = listOf(0.7159, 0.9777, 0.9802, 0.9539, 0.9891, 0.9978, 0.9980, 0.9985, 0.9948, 0.9904, 0.9988)
        VoiceDetector(model).windows(voice).filterIndexed { at, _ -> at % 6 == 0 }.zip(expected).forEach { (own, original) -> assertEquals(original, own.toDouble(), 0.002) }
    }

    @Test fun tellsAVoiceFromNoiseInPiecesOfACall() {
        fun likely(sound: ByteArray) = VoiceDetector(model).let { detector -> (0 until sound.size / CALL_FRAME_BYTES).map { detector.heard(sound.copyOfRange(it * CALL_FRAME_BYTES, (it + 1) * CALL_FRAME_BYTES)) } }
        val random = Random(1)
        assertTrue(likely(voice).drop(3).all { it > 0.75f })
        assertTrue(likely(sound(List(32_000) { random.nextDouble(-4_000.0, 4_000.0) })).all { it < 0.5f })
        assertEquals(0f, VoiceDetector(model).heard(ByteArray(CALL_FRAME_BYTES)))
    }
}
