import { CALL_SAMPLE_RATE } from "@alook/shared/call-live"
import { fromBase64, toBase64 } from "./provider-socket"

const UNIT_SAMPLES = 16_000
const STEP = CALL_SAMPLE_RATE / UNIT_SAMPLES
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

/** The sample at `start` of 24 kHz sound, on the way to 16 kHz. */
function filtered(samples: ArrayLike<number>, start: number, phase: number) {
  const taps = filters[phase]!
  let value = 0
  for (let j = 0; j < taps.length; j++) value += samples[start + j]! * taps[j]!
  return value
}

/** Louder than the noise of a room, as the mean of 16-bit samples. */
const VOICE_LEVEL = 400

export function isVoice(sound: Uint8Array): boolean {
  const pcm = new DataView(sound.buffer, sound.byteOffset, sound.byteLength)
  let sum = 0
  let count = 0
  for (let i = 0; i + 1 < sound.byteLength; i += 8, count++) sum += Math.abs(pcm.getInt16(i, true))
  return count > 0 && sum / count > VOICE_LEVEL
}

/** Sound on its way to the model, which wants 16 kHz in units of a second. */
export class MiniCPMAudio {
  private readonly secondBytes: number
  private readonly pcm: DataView
  private written = 0
  private nextByte = 0
  private oldestByte = 0

  /** Sound that comes too fast is cut to its newest second. A `patient` listener gets all of it, a little later, but for whole seconds of silence. */
  constructor(private readonly rate: 16_000 | 24_000 = CALL_SAMPLE_RATE, private readonly patient = false) {
    this.secondBytes = rate * 2
    this.pcm = new DataView(new ArrayBuffer((patient ? 8 : 2) * this.secondBytes))
  }

  private get endByte(): number {
    return this.written - this.written % 2
  }

  get queuedMs(): number {
    return (this.endByte - this.nextByte) * 1_000 / this.secondBytes
  }

  push(sound: Uint8Array): void {
    const size = this.pcm.byteLength
    for (let i = Math.max(0, sound.length - size); i < sound.length; i++) {
      this.pcm.setUint8((this.written + i) % size, sound[i]!)
    }
    this.written += sound.length
    this.oldestByte = Math.max(this.oldestByte, this.written - size + this.written % 2)
    this.nextByte = Math.max(this.nextByte, this.oldestByte)
  }

  private isSilent(): boolean {
    for (let i = 0; i < this.secondBytes; i++) if (this.pcm.getUint8((this.nextByte + i) % this.pcm.byteLength)) return false
    return true
  }

  take(): string {
    const output = new DataView(new ArrayBuffer(UNIT_SAMPLES * 4))
    const end = this.endByte
    while (this.patient && end - this.nextByte >= this.secondBytes * 2 && this.isSilent()) {
      this.nextByte += this.secondBytes
      this.oldestByte = this.nextByte
    }
    if (!this.patient && end - this.nextByte > this.secondBytes * 1.5) {
      this.nextByte = end - this.secondBytes
      this.oldestByte = this.nextByte
    }
    const count = Math.min(this.rate, (end - this.nextByte) / 2)
    if (count > 0) {
      const samples = new Float32Array(count + 2 * RADIUS - 1)
      for (let i = 0; i < samples.length; i++) {
        const at = this.nextByte + (i - (RADIUS - 1)) * 2
        const offset = Math.max(this.oldestByte, Math.min(end - 2, at))
        samples[i] = this.pcm.getInt16(offset % this.pcm.byteLength, true) / 32_768
      }
      const step = this.rate / UNIT_SAMPLES
      for (let i = 0; i * step < count; i++) {
        const value = step === 1 ? samples[i + RADIUS - 1]! : filtered(samples, Math.floor(i * step), i % 2)
        // In steps of 16 bits, which a compressed connection carries in a quarter less.
        output.setFloat32(i * 4, Math.max(-1, Math.min(1, Math.round(value * 32_768) / 32_768)), true)
      }
      this.nextByte += count * 2
    }
    if (count < this.rate) this.oldestByte = this.nextByte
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

/** The model's 24 kHz speech in the 16 kHz of a phone call, across the pieces it comes in. */
export class PhoneSound {
  private readonly samples = new Array<number>(RADIUS - 1).fill(0)
  /** Where the next output sample lies in the input that is kept. */
  private place = 0

  narrow(sound: Uint8Array): Uint8Array {
    const input = new DataView(sound.buffer, sound.byteOffset, sound.byteLength)
    for (let i = 0; i + 1 < sound.byteLength; i += 2) this.samples.push(input.getInt16(i, true))
    const output: number[] = []
    for (; Math.floor(this.place) + 2 * RADIUS <= this.samples.length; this.place += STEP) {
      const start = Math.floor(this.place)
      output.push(filtered(this.samples, start, this.place === start ? 0 : 1))
    }
    const used = Math.floor(this.place)
    this.samples.splice(0, used)
    this.place -= used
    const pcm = new DataView(new ArrayBuffer(output.length * 2))
    output.forEach((value, i) => { pcm.setInt16(i * 2, Math.max(-32_768, Math.min(32_767, Math.round(value))), true) })
    return new Uint8Array(pcm.buffer)
  }
}
