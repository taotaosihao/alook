import { afterEach, beforeEach, expect, it, vi } from "vitest"

const kept = vi.hoisted(() => ({ parts: [] as { startMs: number; size: number }[], full: false }))
vi.mock("./screen-recordings", () => ({
  SCREEN_PART_MS: 15_000,
  keepPart: async ({ startMs }: { startMs: number }, video: Promise<Blob>) => {
    const { size } = await video
    if (kept.full) throw new Error("no room")
    kept.parts.push({ startMs, size })
  },
}))

import { recordScreen } from "./screen-recorder"

let view: number
let ended: () => void
let nowMs: number | null
const track = { stop: vi.fn(), addEventListener: (_: string, listener: () => void) => { ended = listener } }
const picture = { getVideoTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream
const sound = { getAudioTracks: () => [] } as unknown as MediaStream

class FakeRecorder {
  static isTypeSupported = () => true
  state = "inactive"
  ondataavailable: (event: { data: Blob }) => void = () => undefined
  start() { this.state = "recording" }
  stop() { this.state = "inactive"; queueMicrotask(() => { this.ondataavailable({ data: new Blob(["film"]) }) }) }
}

beforeEach(() => {
  vi.useFakeTimers()
  kept.parts = []; kept.full = false
  view = 0; nowMs = 0
  vi.stubGlobal("HTMLMediaElement", { HAVE_CURRENT_DATA: 2 })
  vi.stubGlobal("MediaStream", class {})
  vi.stubGlobal("MediaRecorder", FakeRecorder)
  vi.stubGlobal("document", { createElement: (name: string) => name === "video"
    ? { readyState: 4, videoWidth: 1_280, videoHeight: 720, play: () => Promise.resolve() }
    : { getContext() { return { canvas: this, drawImage: () => undefined, getImageData: () => ({ data: new Uint8ClampedArray(32 * 32 * 4).fill(view) }) } }, toBlob: (done: (blob: Blob) => void) => { done(new Blob([String(view)])) } } })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks() })

function film(onStill = vi.fn(() => Promise.resolve(true))) {
  const onEnd = vi.fn()
  const screen = recordScreen({ owner: "me", meetingId: "m1", picture, sound, nowMs: () => nowMs, onStill, onEnd })
  return { screen, onStill, onEnd }
}
const pass = async (ms: number) => { if (nowMs !== null) nowMs += ms; await vi.advanceTimersByTimeAsync(ms) }

it("waits until the place in the meeting is known, then keeps one part after the other", async () => {
  nowMs = null
  const { screen, onStill } = film()
  await pass(3_000)
  expect(onStill).not.toHaveBeenCalled()
  nowMs = 60_000
  await vi.advanceTimersByTimeAsync(500)
  await pass(15_000)
  await pass(5_000)
  screen.stop()
  await vi.advanceTimersByTimeAsync(0)
  expect(kept.parts).toEqual([{ startMs: 60_000, size: 4 }, { startMs: 75_000, size: 4 }])
  expect(track.stop).toHaveBeenCalled()
  await pass(60_000)
  expect(kept.parts).toHaveLength(2)
})

it("sends a still only when the view changed, and again when it did not arrive", async () => {
  const onStill = vi.fn(() => Promise.resolve(true))
  film(onStill)
  await pass(2_000)
  expect(onStill).toHaveBeenCalledTimes(1)
  await pass(30_000)
  expect(onStill).toHaveBeenCalledTimes(1)
  view = 200
  onStill.mockResolvedValueOnce(false)
  await pass(2_000)
  expect(onStill).toHaveBeenCalledTimes(2)
  // Not more often than every ten seconds.
  await pass(8_000)
  expect(onStill).toHaveBeenCalledTimes(2)
  await pass(4_000)
  expect(onStill).toHaveBeenCalledTimes(3)
  await pass(30_000)
  expect(onStill).toHaveBeenCalledTimes(3)
})

it.each([["the owner stops sharing", () => { ended() }], ["this device has no room left", () => { kept.full = true }]])("ends when %s", async (_, happen) => {
  const { onEnd } = film()
  happen()
  await pass(16_000)
  expect(onEnd).toHaveBeenCalledOnce()
  expect(track.stop).toHaveBeenCalled()
})
