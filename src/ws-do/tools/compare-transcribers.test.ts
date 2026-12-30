import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { expect, it } from "vitest"
import { toWav } from "../src/meetings/openai-audio"
import { play, readRecording, table } from "./compare-transcribers"
import { characterErrors, middle, speakerErrors, type Said } from "./transcript-score"

const truth: Said[] = [
  { startMs: 0, endMs: 1_000, speaker: "A", text: "自动取料。" }, { startMs: 1_000, endMs: 2_000, speaker: "B", text: "老设备只能读到停机" }, { startMs: 2_000, endMs: 3_000, speaker: "A", text: "OK" },
]

it("counts wrong characters without punctuation, width or order of arrival", () => {
  expect(characterErrors(truth, [truth[2]!, { ...truth[1]!, text: "老设备只能读到停机!" }, { ...truth[0]!, text: "自动取料" }].map((said) => ({ ...said, text: said.text.replace("OK", "ｏｋ") })))).toBe(0)
  expect(characterErrors(truth, [{ ...truth[0]!, text: "自动曲料" }, truth[1]!, truth[2]!])).toBeCloseTo(1 / 15)
  expect(characterErrors(truth, [])).toBe(1)
})

it("compares voices by time, whatever a service calls them", () => {
  const named = (names: (string | null)[]) => truth.map((said, index) => ({ ...said, speaker: names[index]! }))
  expect(speakerErrors(truth, named(["7", "3", "7"]))).toBe(0)
  expect(speakerErrors(truth, named(["7", "7", "7"]))).toBeCloseTo(1 / 3)
  expect(speakerErrors(truth, named(["0", "1", "1-0"]))).toBeCloseTo(1 / 3)
  expect(speakerErrors(truth, named([null, null, null]))).toBeNull()
  expect(middle([5, 1, 3])).toBe(3)
})

it("plays a recording to a real local service and reports the result", async () => {
  const samples = Int16Array.from({ length: 16 * 1_200 }, (_, index) => Math.round(Math.sin(index / 6) * 6_000))
  const file = toWav(new Uint8Array(samples.buffer))
  expect(readRecording(file)).toHaveLength(samples.byteLength)
  const stereo = file.slice()
  new DataView(stereo.buffer).setUint16(22, 2, true)
  expect(() => readRecording(stereo)).toThrow(/mono/)

  const server = createServer((request, response) => { request.resume().on("end", () => { response.setHeader("content-type", "application/json"); response.end('{"text":"自动取料"}') }) })
  await new Promise<void>((done) => { server.listen(0, "127.0.0.1", done) })
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/audio/transcriptions`
    const config = { id: "own", kind: "openai-audio" as const, url, model: "m", options: {}, key: "" }
    const outcome = await play(config, readRecording(file), { language: "zh-CN", terms: [] }, () => { throw new Error("not used") })
    expect(outcome).toMatchObject({ words: [{ text: "自动取料", speaker: null }], gaps: [] })
    const report = table([outcome, { id: "gone", words: [], gaps: [], delays: [], firstWordMs: null, failure: "service error 4002" }], [{ ...truth[0]!, endMs: 1_200 }], { own: 1.5 })
    expect(report).toContain("| own | 0.0% | - | - |")
    expect(report).toContain("| 1.5 | ok |")
    expect(report).toContain("service error 4002")
  } finally {
    server.closeAllConnections()
    server.close()
  }
})
