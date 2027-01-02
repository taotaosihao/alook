import { afterEach, expect, it, vi } from "vitest"
import { openCallAudio } from "./call-audio"

afterEach(() => { vi.unstubAllGlobals() })

it("closes the audio context when the microphone module fails to load", async () => {
  const close = vi.fn()
  vi.stubGlobal("GainNode", class { connect = vi.fn() })
  vi.stubGlobal("AudioContext", class {
    audioWorklet = { addModule: () => Promise.reject(new Error("Module unavailable")) }
    close = close
  })
  await expect(openCallAudio({ onSound: vi.fn(), onPlaying: vi.fn(), onPlayed: vi.fn(), onSpoken: vi.fn() }))
    .rejects.toThrow("Module unavailable")
  expect(close).toHaveBeenCalledOnce()
})

it("turns the call down while the caller speaks, and up again when it was only a word", async ({ onTestFinished }) => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const gain = { setTargetAtTime: vi.fn() }
  const port: { onmessage?: (event: { data: ArrayBuffer }) => void } = {}
  vi.stubGlobal("GainNode", class { gain = gain; connect = vi.fn((to) => to) })
  vi.stubGlobal("AudioWorkletNode", class { port = port; connect = vi.fn((to) => to) })
  vi.stubGlobal("AudioBufferSourceNode", class { connect = vi.fn(); start = vi.fn(); stop = vi.fn() })
  vi.stubGlobal("AudioContext", class {
    audioWorklet = { addModule: () => Promise.resolve() }
    currentTime = 0
    destination = {}
    resume = () => Promise.resolve()
    close = () => Promise.resolve()
    createBuffer = (_: number, length: number, rate: number) => ({ duration: length / rate, getChannelData: () => new Float32Array(length) })
  })
  const onSound = vi.fn()
  const audio = await openCallAudio({ onSound, onPlaying: vi.fn(), onPlayed: vi.fn(), onSpoken: vi.fn() })
  const say = (level: number, times: number) => { for (let i = 0; i < times; i++) port.onmessage!({ data: new Int16Array(1_920).fill(level).buffer }) }
  // Nothing is playing, so there is nothing to turn down.
  say(3_000, 6)
  expect(gain.setTargetAtTime).not.toHaveBeenCalled()
  say(20, 6)
  audio.play(1, new Int16Array(48_000).buffer)
  say(3_000, 2)
  expect(gain.setTargetAtTime).not.toHaveBeenCalled()
  say(3_000, 1)
  expect(gain.setTargetAtTime.mock.calls.map(([value]) => value)).toEqual([0.2])
  // The pause between two words is not the end.
  say(20, 4)
  say(3_000, 1)
  say(20, 4)
  expect(gain.setTargetAtTime).toHaveBeenCalledOnce()
  say(20, 1)
  expect(gain.setTargetAtTime.mock.calls.map(([value]) => value)).toEqual([0.2, 1])
  // A television goes on and on. The call is not kept down by it, and not again before there was a pause.
  say(3_000, 60)
  expect(gain.setTargetAtTime.mock.calls.map(([value]) => value)).toEqual([0.2, 1, 0.2, 1])
  say(20, 5)
  say(3_000, 4)
  say(20, 5)
  expect(gain.setTargetAtTime.mock.calls.map(([value]) => value).slice(4)).toEqual([0.2, 1])
  gain.setTargetAtTime.mockClear()
  // A knock on the table is not a voice, and neither is what a muted microphone hears.
  say(9_000, 1)
  audio.setMuted(true)
  say(3_000, 6)
  expect(gain.setTargetAtTime).not.toHaveBeenCalled()
  expect(onSound.mock.lastCall![0]).toEqual(new ArrayBuffer(3_840))
  audio.close()
})

it("locks native volume keys to the media stream during a live call and releases on close or pagehide", async () => {
  const postMessage = vi.fn()
  const listeners = new Map<string, Set<() => void>>()
  vi.stubGlobal("window", {
    alookCallSpeech: { postMessage },
    addEventListener: (event: string, fn: () => void) => {
      const set = listeners.get(event) ?? new Set()
      set.add(fn)
      listeners.set(event, set)
    },
    removeEventListener: (event: string, fn: () => void) => { listeners.get(event)?.delete(fn) },
  })
  vi.stubGlobal("GainNode", class { gain = { setTargetAtTime: vi.fn() }; connect = vi.fn((to) => to) })
  vi.stubGlobal("AudioWorkletNode", class { port = {}; connect = vi.fn((to) => to) })
  vi.stubGlobal("AudioContext", class {
    audioWorklet = { addModule: () => Promise.resolve() }
    currentTime = 0
    destination = {}
    resume = () => Promise.resolve()
    close = () => Promise.resolve()
  })

  const first = await openCallAudio({ onSound: vi.fn(), onPlaying: vi.fn(), onPlayed: vi.fn(), onSpoken: vi.fn() })
  expect(postMessage.mock.calls.map(([msg]) => JSON.parse(String(msg)))).toEqual([{ type: "media-volume", on: true }])
  first.close()
  first.close()
  expect(postMessage.mock.calls.map(([msg]) => JSON.parse(String(msg)))).toEqual([
    { type: "media-volume", on: true },
    { type: "media-volume", on: false },
  ])
  expect(listeners.get("pagehide")?.size ?? 0).toBe(0)

  postMessage.mockClear()
  const second = await openCallAudio({ onSound: vi.fn(), onPlaying: vi.fn(), onPlayed: vi.fn(), onSpoken: vi.fn() })
  for (const fn of listeners.get("pagehide") ?? []) fn()
  expect(postMessage.mock.calls.map(([msg]) => JSON.parse(String(msg)))).toEqual([
    { type: "media-volume", on: true },
    { type: "media-volume", on: false },
  ])
  second.close()
})
