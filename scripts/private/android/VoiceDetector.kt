package ai.alook.android

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.exp
import kotlin.math.sqrt
import kotlin.math.tanh

private const val WINDOW = 512
/** Each window also gets the end of the one before. */
private const val BEFORE = 64
private const val STEP = 128
private const val WAVE = 256
private const val TONES = 129
private const val MEMORY = 128

private class Layer(val from: Int, val to: Int, val stride: Int, val weights: FloatArray, val offsets: FloatArray)

/** The numbers of the Silero voice detector for 16 kHz, as written by voice_model.py. */
internal class VoiceModel(bytes: ByteArray) {
    private val numbers = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
    private fun take(size: Int) = FloatArray(size).also { numbers.get(it) }
    private fun layer(from: Int, to: Int, stride: Int) = Layer(from, to, stride, take(to * from * 3), take(to))

    private val waves = take(2 * TONES * WAVE)
    private val layers = listOf(layer(TONES, 128, 1), layer(128, 64, 2), layer(64, 64, 2), layer(64, MEMORY, 1))
    private val fromSound = take(4 * MEMORY * MEMORY)
    private val fromMemory = take(4 * MEMORY * MEMORY)
    private val offsets = take(4 * MEMORY).also { sound -> take(4 * MEMORY).forEachIndexed { at, more -> sound[at] += more } }
    private val last = take(MEMORY)
    private val lastOffset = take(1)[0]

    init { require(!numbers.hasRemaining()) { "not the voice model" } }

    private fun sum(weights: FloatArray, row: Int, values: FloatArray, from: Int = 0, size: Int = values.size): Float {
        var sum = 0f
        for (at in 0 until size) sum += weights[row * size + at] * values[from + at]
        return sum
    }

    private fun squash(value: Float) = 1 / (1 + exp(-value))

    /** `sound` is one window with its beginning, `said` and `kept` are what the detector remembers. */
    fun likelihood(sound: FloatArray, said: FloatArray, kept: FloatArray): Float {
        // The end is mirrored, so that the last piece is whole as well.
        val padded = sound.copyOf(sound.size + BEFORE)
        for (at in 0 until BEFORE) padded[sound.size + at] = sound[sound.size - 2 - at]
        var length = (padded.size - WAVE) / STEP + 1
        var values = FloatArray(TONES * length)
        for (tone in 0 until TONES) for (piece in 0 until length) {
            val real = sum(waves, tone, padded, piece * STEP, WAVE)
            val imaginary = sum(waves, TONES + tone, padded, piece * STEP, WAVE)
            values[tone * length + piece] = sqrt(real * real + imaginary * imaginary)
        }
        for (layer in layers) {
            val next = (length - 1) / layer.stride + 1
            val result = FloatArray(layer.to * next)
            for (to in 0 until layer.to) for (piece in 0 until next) {
                var sum = layer.offsets[to]
                val middle = piece * layer.stride
                for (near in 0..2) {
                    val at = middle + near - 1
                    if (at !in 0 until length) continue
                    for (from in 0 until layer.from) sum += layer.weights[(to * layer.from + from) * 3 + near] * values[from * length + at]
                }
                result[to * next + piece] = maxOf(sum, 0f)
            }
            values = result
            length = next
        }
        val gates = FloatArray(4 * MEMORY) { offsets[it] + sum(fromSound, it, values) + sum(fromMemory, it, said) }
        var result = lastOffset
        for (at in 0 until MEMORY) {
            kept[at] = squash(gates[MEMORY + at]) * kept[at] + squash(gates[at]) * tanh(gates[2 * MEMORY + at])
            said[at] = squash(gates[3 * MEMORY + at]) * tanh(kept[at])
            result += last[at] * maxOf(said[at], 0f)
        }
        return squash(result)
    }
}

/** Follows one voice, and says how likely it is that somebody speaks: from 0 to 1. */
internal class VoiceDetector(private val model: VoiceModel) {
    private val window = FloatArray(BEFORE + WINDOW)
    private var filled = BEFORE
    private val said = FloatArray(MEMORY)
    private val kept = FloatArray(MEMORY)
    private var latest = 0f

    fun heard(sound: ByteArray): Float {
        // A line or a microphone that is off.
        if (sound.all { it.toInt() == 0 }) return 0f
        var most = 0f
        for (at in 0 until sound.size - 1 step 2) {
            window[filled++] = (sampleAt(sound, at) / 32_768).toFloat()
            if (filled < window.size) continue
            latest = model.likelihood(window, said, kept)
            most = maxOf(most, latest)
            window.copyInto(window, 0, WINDOW)
            filled = BEFORE
        }
        return if (sound.size / 2 < WINDOW) latest else most
    }
}
