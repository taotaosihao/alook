import { afterEach, expect, it, vi } from "vitest"
import { openCallAudio } from "./call-audio"

afterEach(() => { vi.unstubAllGlobals() })

it("closes the audio context when the microphone module fails to load", async () => {
  const close = vi.fn()
  vi.stubGlobal("AudioContext", class {
    audioWorklet = { addModule: () => Promise.reject(new Error("Module unavailable")) }
    close = close
  })
  await expect(openCallAudio({ onSound: vi.fn(), onPlaying: vi.fn(), onPlayed: vi.fn(), onSpoken: vi.fn() }))
    .rejects.toThrow("Module unavailable")
  expect(close).toHaveBeenCalledOnce()
})
