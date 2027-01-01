import { Buffer } from "node:buffer"
import { expect, it } from "vitest"
import { decodeMiniCPMAudio, MiniCPMAudio, PhoneSound } from "./minicpm-audio"

function microphone(count: number, sample: (index: number) => number) {
  const bytes = Buffer.alloc(count * 2)
  for (let i = 0; i < count; i++) bytes.writeInt16LE(Math.round(sample(i)), i * 2)
  return bytes
}

function take(audio: MiniCPMAudio) {
  const bytes = Buffer.from(audio.take(), "base64")
  expect(bytes).toHaveLength(64_000)
  return Array.from({ length: 16_000 }, (_, i) => bytes.readFloatLE(i * 4))
}

it("sends a full second of silence when empty and pads only the missing samples", () => {
  const audio = new MiniCPMAudio()
  expect(take(audio).every((value) => value === 0)).toBe(true)
  const bytes = microphone(6_001, (i) => i === 6_000 ? 0x1234 : -16_384)
  audio.push(bytes.subarray(0, 1))
  expect(audio.queuedMs).toBe(0)
  audio.push(bytes.subarray(1, 2_713))
  audio.push(bytes.subarray(2_713, -1))
  expect(audio.queuedMs).toBe(250)
  const unit = take(audio)
  expect(audio.queuedMs).toBe(0)
  expect(unit.slice(0, 4_000).every((value) => value === -0.5)).toBe(true)
  expect(unit.slice(4_000).every((value) => value === 0)).toBe(true)
  audio.push(bytes.subarray(-1))
  expect(audio.queuedMs).toBe(1 / 24)
  const tail = take(audio)
  expect(tail[0]).toBe(0x1234 / 32_768)
  expect(tail.slice(1).every((value) => value === 0)).toBe(true)
  expect(take(audio).every((value) => value === 0)).toBe(true)
})

it.each([997.25, 6_000])("keeps a %d Hz tone in phase across 80 ms microphone frames and the one-second boundary", (hz) => {
  const audio = new MiniCPMAudio()
  const tone = (seconds: number) => 0.5 * Math.sin(2 * Math.PI * hz * seconds)
  const bytes = microphone(48_000, (i) => 32_768 * tone(i / 24_000))
  const output: number[] = []
  for (let frame = 0; frame < 25; frame++) {
    audio.push(bytes.subarray(frame * 3_840, (frame + 1) * 3_840))
    if (frame === 12 || frame === 24) output.push(...take(audio))
  }
  let error = 0
  for (let i = 32; i < output.length - 32; i++) error = Math.max(error, Math.abs(output[i]! - tone(i / 16_000)))
  expect(error).toBeLessThan(0.005)
  expect(take(audio).every((value) => value === 0)).toBe(true)
})

it("cuts what comes too fast to its newest second, unless the listener is patient", () => {
  const sound = microphone(3 * 16_000, (i) => (Math.floor(i / 16_000) + 1) * 1_024)
  const hurried = new MiniCPMAudio(16_000)
  hurried.push(sound)
  expect(take(hurried)[0]).toBe(3 / 32)
  const patient = new MiniCPMAudio(16_000, true)
  patient.push(sound)
  expect([take(patient), take(patient), take(patient)].map(([first]) => first)).toEqual([1 / 32, 2 / 32, 3 / 32])
})

it("leaves out silence for a patient listener that is behind, and nothing else", () => {
  const audio = new MiniCPMAudio(16_000, true)
  audio.push(microphone(6 * 16_000, (i) => [1, 0, 0, 2, 0, 0][Math.floor(i / 16_000)]! * 1_024))
  expect([take(audio), take(audio), take(audio)].map(([first]) => first)).toEqual([1 / 32, 2 / 32, 0])
  expect(audio.queuedMs).toBe(0)
})

it("preserves all 16 late frames after a take with only 9 frames of 80 ms", () => {
  const audio = new MiniCPMAudio()
  const frames = microphone(48_000, (i) => (Math.floor(i / 1_920) + 1) * 1_024)
  for (let i = 0; i < 9; i++) audio.push(frames.subarray(i * 3_840, (i + 1) * 3_840))
  expect(audio.queuedMs).toBe(720)
  const early = take(audio)
  expect(early[11_519]).toBe(9 / 32)
  expect(early.slice(11_520).every((value) => value === 0)).toBe(true)

  for (let i = 9; i < 25; i++) audio.push(frames.subarray(i * 3_840, (i + 1) * 3_840))
  expect(audio.queuedMs).toBe(1_280)
  const late = take(audio)
  expect(audio.queuedMs).toBe(280)
  late.push(...take(audio))
  expect(audio.queuedMs).toBe(0)
  for (let i = 0; i < 16; i++) expect(late[i * 1_280 + 320]).toBe((i + 10) / 32)
  expect(late[20_479]).toBe(25 / 32)
  expect(late.slice(20_480).every((value) => value === 0)).toBe(true)
})

it("allows a caller to wait for four late frames and take two full seconds without padding", () => {
  const audio = new MiniCPMAudio()
  const frame = microphone(1_920, () => 8_192)
  for (let i = 0; i < 9; i++) audio.push(frame)
  for (const ms of [800, 880, 960, 1_040]) {
    audio.push(frame)
    expect(audio.queuedMs).toBe(ms)
  }
  expect(take(audio).every((value) => value === 0.25)).toBe(true)
  expect(audio.queuedMs).toBe(40)
  for (let i = 0; i < 12; i++) audio.push(frame)
  expect(audio.queuedMs).toBe(1_000)
  expect(take(audio).every((value) => value === 0.25)).toBe(true)
  expect(audio.queuedMs).toBe(0)
})

it.each([
  [35_999, 11_999],
  [36_000, 12_000],
  [36_001, 0],
])("only skips to the latest second above 1.5 seconds (%i queued samples)", (count, remaining) => {
  const audio = new MiniCPMAudio()
  audio.push(microphone(count, (i) => i < count - 24_000 ? -8_192 : 16_384))
  expect(audio.queuedMs).toBe(count / 24)
  const unit = take(audio)
  expect(unit[0]).toBe(remaining ? -0.25 : 0.5)
  expect(unit.at(-1)).toBe(0.5)
  expect(audio.queuedMs).toBe(remaining / 24)
})

it("filters out a 9 kHz tone before it can alias to 7 kHz", () => {
  const audio = new MiniCPMAudio()
  audio.push(microphone(24_000, (i) => 24_000 * Math.sin(2 * Math.PI * 9_000 * i / 24_000)))
  const samples = take(audio).slice(32, -32)
  expect(Math.max(...samples.map(Math.abs))).toBeLessThan(0.002)
})

it("limits filter overshoot on a full-scale step", () => {
  const audio = new MiniCPMAudio()
  audio.push(microphone(24_000, (i) => i < 12_000 ? -32_768 : 32_767))
  const unit = take(audio)
  expect(unit[0]).toBe(-1)
  expect(unit.at(-1)).toBe(32_767 / 32_768)
  expect(unit.every((value) => value >= -1 && value <= 1)).toBe(true)
})

it("keeps the latest second on overflow without splitting a sample at wraparound", () => {
  const audio = new MiniCPMAudio()
  const burst = microphone(6 * 24_000 + 1, (i) => Math.min(5, Math.floor(i / 24_000)) * 4_096 + 87)
  audio.push(burst.subarray(0, -1))
  expect(audio.queuedMs).toBe(47_999 / 24)
  const unit = take(audio)
  expect(audio.queuedMs).toBe(0)
  expect(unit[100]).toBe(5 / 8 + 87 / 32_768)
  expect(unit.at(-1)).toBe(5 / 8 + 87 / 32_768)
  audio.push(burst.subarray(-1))
  const tail = take(audio)
  expect(tail[0]).toBe(5 / 8 + 87 / 32_768)
  expect(tail.slice(1).every((value) => value === 0)).toBe(true)
})

it("converts each 24 kHz float to little-endian PCM16, clamps peaks and silences non-finite samples", () => {
  const values = [-3, -1, -0.5, 0, 0.5, 1, 3, NaN, Infinity, -Infinity]
  const bytes = Buffer.alloc(values.length * 4)
  values.forEach((value, i) => bytes.writeFloatLE(value, i * 4))
  const pcm = Buffer.from(decodeMiniCPMAudio(bytes.toString("base64")))
  expect(pcm).toHaveLength(values.length * 2)
  expect(values.map((_, i) => pcm.readInt16LE(i * 2))).toEqual([-32_768, -32_768, -16_384, 0, 16_384, 32_767, 32_767, 0, 0, 0])
})

it("rejects malformed base64 and empty or truncated float32 payloads", () => {
  expect(() => decodeMiniCPMAudio("!!!!")).toThrow()
  for (const length of [0, 1, 2, 3, 5, 6, 7]) {
    expect(() => decodeMiniCPMAudio(Buffer.alloc(length).toString("base64"))).toThrow(/length/)
  }
})

it("passes the 16 kHz sound of a phone call on unchanged", () => {
  const audio = new MiniCPMAudio(16_000)
  audio.push(microphone(24_000, (i) => i % 4_096))
  expect(audio.queuedMs).toBe(1_500)
  const unit = take(audio)
  expect(unit.every((value, i) => value === (i % 4_096) / 32_768)).toBe(true)
  expect(audio.queuedMs).toBe(500)
  const rest = take(audio)
  expect(rest[7_999]).toBe((23_999 % 4_096) / 32_768)
  expect(rest.slice(8_000).every((value) => value === 0)).toBe(true)
})

it("turns speech into 16 kHz without a seam between uneven pieces", () => {
  const sound = new PhoneSound()
  const tone = (seconds: number) => 16_000 * Math.sin(2 * Math.PI * 997.25 * seconds)
  const bytes = microphone(24_000, (i) => tone(i / 24_000))
  const output: number[] = []
  for (let at = 0, size = 2; at < bytes.length; at += size, size = (size * 3) % 1_994 + 2) {
    const piece = sound.narrow(bytes.subarray(at, at + size))
    const pcm = new DataView(piece.buffer)
    for (let i = 0; i < piece.byteLength; i += 2) output.push(pcm.getInt16(i, true))
  }
  expect(output.length).toBeGreaterThan(15_950)
  let error = 0
  for (let i = 32; i < output.length; i++) error = Math.max(error, Math.abs(output[i]! - tone(i / 16_000)))
  expect(error).toBeLessThan(80)
  const high = new PhoneSound().narrow(microphone(4_800, (i) => 24_000 * Math.sin(2 * Math.PI * 9_500 * i / 24_000)))
  const folded = Array.from({ length: high.byteLength / 2 - 32 }, (_, i) => new DataView(high.buffer).getInt16((i + 32) * 2, true))
  expect(Math.max(...folded.map(Math.abs))).toBeLessThan(80)
})
