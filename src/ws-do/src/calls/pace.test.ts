import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { Pace } from "./pace"

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** The service: a piece a second, three at once after a pause. Says how many pieces were too much, and how many it took. */
function service(delayOf: (at: number) => number, { wantsToGoEvery = 1_000, forMs = 120_000, confirms = true } = {}) {
  vi.setSystemTime(0)
  const pace = new Pace()
  const arrivals: { id: string; at: number }[] = []
  const answers: { id: string; at: number }[] = []
  let left = 3, countedAt = 0, tooMuch = 0, taken = 0, longest = 0
  let dueAt = 0, serial = 0, lastArrival = 0
  for (let now = 0; now < forMs; now += 20) {
    vi.setSystemTime(now)
    while (arrivals[0] && arrivals[0].at <= now) {
      const { id } = arrivals.shift()!
      left = Math.min(3, left + (now - countedAt) / 1_000) - 1
      countedAt = now
      if (left < 0) tooMuch++
      taken++
      if (confirms) answers.push({ id, at: now + 150 })
    }
    while (answers[0] && answers[0].at <= now) pace.confirmed(answers.shift()!.id, now)
    longest = Math.max(longest, pace.stuckMs(now))
    if (now < dueAt || !pace.mayGo(now)) continue
    const id = `unit_${serial++}`
    lastArrival = Math.max(lastArrival, now + delayOf(now))
    arrivals.push({ id, at: lastArrival })
    pace.sent(id, now)
    dueAt = now + wantsToGoEvery
  }
  return { tooMuch, taken, longest }
}

it("lets a piece go every second on a steady way", () => {
  expect(service(() => 130)).toMatchObject({ tooMuch: 0, taken: 120 })
  expect(service(() => 130, { confirms: false })).toMatchObject({ tooMuch: 0, taken: 120 })
})

it("never sends more than the service takes when it has to catch up", () => {
  for (const confirms of [true, false]) {
    const { tooMuch, taken } = service(() => 130, { wantsToGoEvery: 880, confirms })
    expect(tooMuch).toBe(0)
    expect(taken).toBeGreaterThan(118)
  }
})

it.each([1_500, 3_000, 4_500, 7_000])("holds back while the way is stuck for %i ms, and goes on after that", (stuck) => {
  const delay = (at: number) => at % 20_000 >= 10_000 && at % 20_000 < 10_000 + stuck ? 10_000 + stuck - at % 20_000 : 130
  for (const wantsToGoEvery of [880, 1_000]) {
    const { tooMuch, taken, longest } = service(delay, { wantsToGoEvery })
    expect(tooMuch).toBe(0)
    expect(taken).toBeGreaterThan(118 - 6 * stuck / 1_000)
    expect(longest).toBeGreaterThan(stuck - 1_100)
  }
})

it("counts what went out before the first confirmation", () => {
  for (let late = 200; late <= 2_600; late += 200) expect(service((at) => Math.max(130, late - at))).toMatchObject({ tooMuch: 0 })
})

it("copes with a way that takes now longer and now shorter", () => {
  let seed = 7
  const random = () => (seed = seed * 16_807 % 2_147_483_647) / 2_147_483_647
  for (let i = 0; i < 20; i++) expect(service((at) => 100 + (at < 2_000 ? 0 : random() ** 4 * 3_000), { wantsToGoEvery: 900 })).toMatchObject({ tooMuch: 0 })
})
