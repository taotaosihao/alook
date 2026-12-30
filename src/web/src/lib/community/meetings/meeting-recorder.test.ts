import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { MEETING_SOUND_KEPT_MS, type MeetingServerMessage } from "@alook/shared/community-meeting-live"
import { ApiError } from "@/lib/errors"
import { openBrowserRecorder, SoundTail, type RecorderState } from "./meeting-recorder"

const frame = (value: number) => Int16Array.of(value).buffer
const values = (frames: readonly unknown[]) => frames.filter((item) => item instanceof ArrayBuffer).map((item) => new Int16Array(item as ArrayBuffer)[0])

class FakeSocket extends EventTarget {
  static all: FakeSocket[] = []
  readonly sent: unknown[] = []
  constructor(readonly url: string) { super(); FakeSocket.all.push(this) }
  send(data: unknown) { this.sent.push(data) }
  close() { this.dispatchEvent(new Event("close")) }
  open() { this.dispatchEvent(new Event("open")) }
  tell(message: MeetingServerMessage) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })) }
  posts() { return this.sent.filter((item): item is string => typeof item === "string").map((item) => JSON.parse(item) as unknown) }
}

let speak: (value: number) => void = () => undefined
const track = { stop: vi.fn(), addEventListener: vi.fn() }
const getUserMedia = vi.fn()
const heard = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  FakeSocket.all = []
  track.stop.mockClear()
  getUserMedia.mockResolvedValue({ getTracks: () => [track], getAudioTracks: () => [track] })
  const node = { connect: <T,>(next: T) => next }
  heard.mockReset().mockReturnValue(node)
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } })
  vi.stubGlobal("WebSocket", FakeSocket)
  vi.stubGlobal("GainNode", class { connect = node.connect })
  vi.stubGlobal("AudioContext", class {
    audioWorklet = { addModule: () => Promise.resolve() }
    destination = node
    createMediaStreamSource = heard
    resume = () => Promise.resolve()
    close = () => Promise.resolve()
  })
  vi.stubGlobal("AudioWorkletNode", class {
    port: { onmessage?: (event: { data: ArrayBuffer }) => void } = {}
    connect = node.connect
    constructor() { speak = (value) => { this.port.onmessage?.({ data: frame(value) }) } }
  })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

function record(connect: () => Promise<string> = () => Promise.resolve("wss://example.test/m")) {
  const states: RecorderState[] = []
  const recorder = openBrowserRecorder({ connect, onState: (state) => { states.push(state) } })
  return { recorder, states }
}

it("sends again what the server had not settled when the connection broke", async () => {
  const { states } = record()
  await vi.advanceTimersByTimeAsync(0)
  const [first] = FakeSocket.all
  speak(1)
  first!.open()
  expect(first!.posts()).toEqual([{ type: "record" }])
  first!.tell({ type: "ready", ms: 5_000 })
  speak(2)
  speak(3)
  expect(values(first!.sent)).toEqual([1, 2, 3])
  first!.tell({ type: "heard", ms: 5_080 })
  first!.close()
  expect(states.at(-1)).toEqual({ phase: "reconnecting" })
  speak(4)
  await vi.advanceTimersByTimeAsync(1_000)
  const second = FakeSocket.all[1]!
  second.open()
  second.tell({ type: "ready", ms: 5_160 })
  expect(values(second.sent)).toEqual([3, 4])
  expect(second.posts()).toEqual([{ type: "record" }])
  expect(states.at(-1)).toEqual({ phase: "recording" })
})

it("says what is lost when the connection was away for too long", () => {
  const tail = new SoundTail()
  tail.from(0)
  for (let index = 0; index < MEETING_SOUND_KEPT_MS / 80 + 2; index += 1) tail.add(frame(index))
  const { lostUntil, frames } = tail.from(0)
  expect(lostUntil).toBe(160)
  expect(values(frames.slice(0, 1))).toEqual([2])
})

it("stops the microphone and tells the server when the owner pauses", async () => {
  const { recorder, states } = record()
  await vi.advanceTimersByTimeAsync(0)
  const [socket] = FakeSocket.all
  socket!.open()
  socket!.tell({ type: "ready", ms: 0 })
  recorder.stop()
  expect(socket!.posts().at(-1)).toEqual({ type: "stop" })
  expect(track.stop).toHaveBeenCalledOnce()
  expect(states.at(-1)).toEqual({ phase: "stopped" })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(FakeSocket.all).toHaveLength(1)
})

it("stops when another device takes over, and does not come back by itself", async () => {
  const { states } = record()
  await vi.advanceTimersByTimeAsync(0)
  FakeSocket.all[0]!.open()
  FakeSocket.all[0]!.tell({ type: "over", reason: "replaced" })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(states.at(-1)).toEqual({ phase: "stopped", reason: "replaced" })
  expect(FakeSocket.all).toHaveLength(1)
})

it("explains a refused microphone and never connects", async () => {
  getUserMedia.mockRejectedValue(new DOMException("no", "NotAllowedError"))
  const { states } = record()
  await vi.advanceTimersByTimeAsync(0)
  expect(states.at(-1)).toEqual({ phase: "stopped", reason: "denied" })
  expect(FakeSocket.all).toHaveLength(0)
})

it("keeps trying while the server is unreachable, but not when the meeting is over", async () => {
  const connect = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new TypeError("offline")).mockRejectedValueOnce(new ApiError("ended", 409))
  const { states } = record(connect)
  await vi.advanceTimersByTimeAsync(0)
  expect(states.at(-1)).toEqual({ phase: "reconnecting" })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(connect).toHaveBeenCalledTimes(2)
  expect(states.at(-1)).toEqual({ phase: "stopped", reason: "ended" })
})

it("mixes in what the computer plays, and stops both when sharing stops", async () => {
  const states: RecorderState[] = []
  let ended: () => void = () => undefined
  const shared = { stop: vi.fn(), addEventListener: (_: string, listener: () => void) => { ended = listener } }
  const computer = { getTracks: () => [shared], getAudioTracks: () => [shared] } as unknown as MediaStream
  const close = vi.fn()
  openBrowserRecorder({ connect: () => Promise.resolve("wss://alook.test/m"), computer: { sound: computer, picture: null, close }, onState: (state) => { states.push(state) } })
  await vi.advanceTimersByTimeAsync(0)
  expect(heard).toHaveBeenCalledTimes(2)
  expect(heard).toHaveBeenCalledWith(computer)
  ended()
  expect(states.at(-1)).toEqual({ phase: "stopped", reason: "unshared" })
  expect(track.stop).toHaveBeenCalled()
  expect(shared.stop).toHaveBeenCalled()
  expect(close).toHaveBeenCalledOnce()
})
