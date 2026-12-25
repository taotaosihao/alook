import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { openProviderSocket } from "./provider-socket"

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("gives up on a service that does not answer, but never on an open connection", async () => {
  const signals: AbortSignal[] = []
  let answer: "never" | "open" = "open"
  vi.stubGlobal("fetch", (_url: string, { signal }: { signal: AbortSignal }) => {
    signals.push(signal)
    if (answer === "open") return Promise.resolve({ webSocket: { accept: vi.fn() } })
    return new Promise((_resolve, reject) => { signal.addEventListener("abort", () => { reject(new Error("too late")) }) })
  })
  await openProviderSocket("wss://ears.test", {})
  await vi.advanceTimersByTimeAsync(60_000)
  expect(signals[0]!.aborted).toBe(false)

  answer = "never"
  const waiting = expect(openProviderSocket("wss://ears.test", {})).rejects.toThrow("too late")
  await vi.advanceTimersByTimeAsync(8_000)
  await waiting
})
