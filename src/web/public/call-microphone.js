const RATE = 24000
const FRAME = 1920

/** Sends the microphone as 16-bit frames of 80 ms, and silence while there is none, so the call hears a steady stream. */
class CallMicrophone extends AudioWorkletProcessor {
  frame = new Int16Array(FRAME)
  filled = 0
  position = 0
  last = 0

  process([input]) {
    const samples = input[0] ?? new Float32Array(128)
    const step = sampleRate / RATE
    while (this.position < samples.length) {
      const index = Math.floor(this.position)
      const before = index === 0 ? this.last : samples[index - 1]
      const value = before + (samples[index] - before) * (this.position - index)
      this.frame[this.filled] = Math.max(-1, Math.min(1, value)) * 32767
      this.filled += 1
      this.position += step
      if (this.filled === FRAME) {
        this.port.postMessage(this.frame.buffer, [this.frame.buffer])
        this.frame = new Int16Array(FRAME)
        this.filled = 0
      }
    }
    this.position -= samples.length
    this.last = samples[samples.length - 1]
    return true
  }
}

registerProcessor("call-microphone", CallMicrophone)
