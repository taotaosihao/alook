import { CALL_SAMPLE_RATE } from "@alook/shared/call-live"
import { fromBase64, toBase64 } from "./provider-socket"

const UNIT_SAMPLES = 16_000
const INPUT_STEP = CALL_SAMPLE_RATE / UNIT_SAMPLES
const SECOND_BYTES = CALL_SAMPLE_RATE * 2
const BUFFER_BYTES = 2 * SECOND_BYTES
const MAX_QUEUED_BYTES = SECOND_BYTES * 1.5
const RADIUS = 24

function lowPass(phase: number) {
  const cutoff = 2 * 7_200 / CALL_SAMPLE_RATE
  const taps = Float64Array.from({ length: 2 * RADIUS }, (_, index) => {
    const angle = Math.PI * (index - (RADIUS - 1) - phase)
    const sinc = angle === 0 ? cutoff : Math.sin(angle * cutoff) / angle
    return sinc * (0.5 + 0.5 * Math.cos(angle / RADIUS))
  })
  const gain = taps.reduce((sum, value) => sum + value, 0)
  return taps.map((value) => value / gain)
}

const filters = [lowPass(0), lowPass(0.5)]

export class MiniCPMAudio {
  private readonly pcm = new DataView(new ArrayBuffer(BUFFER_BYTES))
  private written = 0
  private nextByte = 0
  private oldestByte = 0

  private get endByte(): number {
    return this.written - this.written % 2
  }

  get queuedMs(): number {
    return (this.endByte - this.nextByte) * 1_000 / SECOND_BYTES
  }

  push(sound: Uint8Array): void {
    for (let i = Math.max(0, sound.length - BUFFER_BYTES); i < sound.length; i++) {
      this.pcm.setUint8((this.written + i) % BUFFER_BYTES, sound[i]!)
    }
    this.written += sound.length
    this.oldestByte = Math.max(this.oldestByte, this.written - BUFFER_BYTES + this.written % 2)
    this.nextByte = Math.max(this.nextByte, this.oldestByte)
  }

  take(): string {
    const output = new DataView(new ArrayBuffer(UNIT_SAMPLES * 4))
    const end = this.endByte
    if (end - this.nextByte > MAX_QUEUED_BYTES) {
      this.nextByte = end - SECOND_BYTES
      this.oldestByte = this.nextByte
    }
    const count = Math.min(CALL_SAMPLE_RATE, (end - this.nextByte) / 2)
    if (count > 0) {
      const samples = new Float32Array(count + 2 * RADIUS - 1)
      for (let i = 0; i < samples.length; i++) {
        const at = this.nextByte + (i - (RADIUS - 1)) * 2
        const offset = Math.max(this.oldestByte, Math.min(end - 2, at))
        samples[i] = this.pcm.getInt16(offset % BUFFER_BYTES, true) / 32_768
      }
      for (let i = 0; i * INPUT_STEP < count; i++) {
        const start = Math.floor(i * INPUT_STEP)
        const taps = filters[i % 2]!
        let value = 0
        for (let j = 0; j < taps.length; j++) value += samples[start + j]! * taps[j]!
        output.setFloat32(i * 4, Math.max(-1, Math.min(1, value)), true)
      }
      this.nextByte += count * 2
    }
    if (count < CALL_SAMPLE_RATE) this.oldestByte = this.nextByte
    return toBase64(new Uint8Array(output.buffer))
  }
}

export function decodeMiniCPMAudio(audio: string): Uint8Array {
  const bytes = fromBase64(audio)
  if (bytes.length === 0 || bytes.length % 4 !== 0) throw new Error("Invalid MiniCPM float32 audio length")
  const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const pcm = new DataView(new ArrayBuffer(bytes.length / 2))
  for (let i = 0; i < bytes.length; i += 4) {
    const value = input.getFloat32(i, true)
    const sample = Number.isFinite(value) ? Math.round(value * 32_768) : 0
    pcm.setInt16(i / 2, Math.max(-32_768, Math.min(32_767, sample)), true)
  }
  return new Uint8Array(pcm.buffer)
}
