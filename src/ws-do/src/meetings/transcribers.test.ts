import { createHmac } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SpeechCutter, type SpeechPiece } from "./speech-cutter"
import { SteadyTranscriber } from "./steady-transcriber"
import { MEETING_BYTES_PER_MS, type HeardWords, type TranscriberConfig } from "./transcriber"
import { openTranscriber, readTranscribers } from "./transcribers"

const live: TranscriberConfig = { id: "live", kind: "tencent-realtime", url: "wss://asr.test/asr/v2/125", model: "speaker-model", options: { convert_num_mode: 3 }, key: "id-1:secret-1" }
const upload: TranscriberConfig = { id: "own", kind: "openai-audio", url: "https://own.test/v1/audio/transcriptions", model: "small", options: { temperature: 0 }, key: "k" }
const quiet = (ms: number) => new Uint8Array(ms * MEETING_BYTES_PER_MS)
const talk = (ms: number) => {
  const samples = Int16Array.from({ length: ms * 16 }, (_, index) => Math.round(Math.sin(index / 6) * 6_000))
  return new Uint8Array(samples.buffer)
}

class FakeSocket {
  sent: (string | Uint8Array)[] = []
  closed = false
  private listeners: Record<string, ((event: { data?: unknown }) => void)[]> = {}
  constructor(readonly address: URL) {}
  addEventListener(name: string, listener: (event: never) => void) { (this.listeners[name] ??= []).push(listener as never) }
  send(data: string | Uint8Array) { this.sent.push(data) }
  close() { this.closed = true }
  fire(name: string, data?: unknown) { for (const listener of this.listeners[name] ?? []) listener({ data: typeof data === "object" ? JSON.stringify(data) : data }) }
  sentence(id: number, speaker: number, text: string, final: boolean, start = id * 1_000) {
    this.fire("message", { code: 0, sentences: { sentence_list: [{ sentence_id: id, speaker_id: speaker, sentence: text, sentence_type: final ? 1 : 0, start_time: start, end_time: start + 900 }] } })
  }
}

const sockets: FakeSocket[] = []
const realTick = setImmediate
const realNow = performance.now.bind(performance)
/** Signing runs outside the fake clock. */
async function connected(count: number) {
  for (const until = realNow() + 4_000; realNow() < until && sockets.length < count;) await new Promise((resolve) => { realTick(resolve) })
  await new Promise((resolve) => { realTick(resolve) })
}
const openSocket = async (address: string) => { const socket = new FakeSocket(new URL(address)); sockets.push(socket); return socket as never }
beforeEach(() => { sockets.length = 0; vi.useFakeTimers({ now: 1_800_000_000_000 }) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe("settings", () => {
  const listed = JSON.stringify([{ id: "live", kind: "tencent-realtime", url: "wss://a.test", model: "m", options: { a: 1 } }, { id: "own-box", kind: "openai-audio", url: "http://b.test" }])

  it("reads any number of services, their keys and the default", () => {
    expect(readTranscribers({})).toEqual([])
    const settings = { MEETING_TRANSCRIBERS: listed, MEETING_TRANSCRIBER_KEY_LIVE: " a:b ", MEETING_TRANSCRIBER_KEY_OWN_BOX: "c" }
    expect(readTranscribers(settings).map(({ id, key }) => [id, key])).toEqual([["live", "a:b"], ["own-box", "c"]])
    expect(readTranscribers({ ...settings, MEETING_TRANSCRIBER_DEFAULT: "own-box" }).map(({ id }) => id)).toEqual(["own-box", "live"])
  })

  it.each([
    ["not json", /valid JSON/], ["{}", /list/], ['[{"id":"A B"}]', /\.id/], ['[{"id":"a","kind":"other","url":"wss://a"}]', /one of/],
    ['[{"id":"a","kind":"openai-audio","url":"file:///x"}]', /web address/], ['[{"id":"a","kind":"openai-audio","url":"https://a","options":{"x":[]}}]', /options/],
    ['[{"id":"a","kind":"openai-audio","url":"https://a"},{"id":"a","kind":"openai-audio","url":"https://a"}]', /twice/],
  ])("explains a mistake in %s", (text, message) => { expect(() => readTranscribers({ MEETING_TRANSCRIBERS: text })).toThrow(message) })

  it("never repeats a key that was put in the wrong place", () => {
    const wrong = JSON.stringify([{ id: "a", kind: "openai-audio", url: "https://a.test", key: "SECRET" }])
    expect(() => readTranscribers({ MEETING_TRANSCRIBERS: wrong })).toThrow(/MEETING_TRANSCRIBER_KEY_A$/)
    expect(() => readTranscribers({ MEETING_TRANSCRIBERS: listed, MEETING_TRANSCRIBER_DEFAULT: "none" })).toThrow(/DEFAULT/)
  })
})

describe("realtime service with speakers", () => {
  it("signs the plain values, corrects a sentence in place and reports the voice once known", async () => {
    const heard: HeardWords[] = []
    const line = await openTranscriber(live, { language: "zh-CN", terms: ["取料", "a|b"] }, { words: (words) => heard.push(words), missed: vi.fn(), lost: vi.fn() }, openSocket)
    const socket = sockets[0]!
    const query = socket.address.searchParams
    const signature = query.get("signature")!
    query.delete("signature")
    const plain = `asr.test/asr/v2/125?${[...query].map(([name, value]) => `${name}=${value}`).join("&")}`
    expect([...query.keys()]).toEqual([...query.keys()].sort())
    expect(signature).toBe(createHmac("sha1", "secret-1").update(plain).digest("base64"))
    expect(Object.fromEntries(query)).toMatchObject({ engine_model_type: "speaker-model", hotword_list: "取料|10,a b|10", convert_num_mode: "3", enable_speaker_context: "1", voice_format: "1" })
    expect(socket.address.href).not.toContain("secret-1")

    socket.fire("message", { code: 0, speaker_context_id: "ctx" })
    socket.sentence(0, -1, "自动", false)
    socket.sentence(0, 1, "自动取料", true)
    expect(heard.map(({ speaker, text, final }) => [speaker, text, final])).toEqual([[null, "自动", false], ["1", "自动取料", true]])
    expect(new Set(heard.map(({ id }) => id)).size).toBe(1)
    expect(line.resume).toBe("ctx")

    const finished = line.finish()
    expect(socket.sent.at(-1)).toBe('{"type":"end"}')
    socket.sentence(1, 0, "好", true)
    socket.fire("message", { code: 0, final: 1 })
    await finished
    expect(heard.at(-1)?.text).toBe("好")
    expect(socket.closed).toBe(true)
  })

  it("tells a passing fault from a wrong key, without repeating the service's message", async () => {
    for (const [code, retry] of [[5000, true], [4002, false], [4005, false]] as const) {
      const lost = vi.fn()
      await openTranscriber(live, { language: "zh-CN", terms: [] }, { words: vi.fn(), missed: vi.fn(), lost }, openSocket)
      sockets.at(-1)!.fire("message", { code, message: "secretid id-1 refused" })
      sockets.at(-1)!.fire("close")
      expect(lost.mock.calls).toEqual([[`service error ${code}`, retry]])
    }
  })
})

describe("a line that loses its connection", () => {
  const setup = (config: TranscriberConfig = live) => {
    const words: HeardWords[] = []
    const gaps: [number, number][] = []
    const states: string[] = []
    const line = new SteadyTranscriber(config, { language: "zh-CN", terms: [] }, { words: (heard) => words.push(heard), gap: (start, end) => gaps.push([start, end]), state: (state) => states.push(state) }, openSocket)
    return { line, words, gaps, states }
  }

  it("keeps time and voices, sends a short tail and names the missing stretch", async () => {
    const { line, words, gaps, states } = setup()
    line.start()
    await connected(1)
    sockets[0]!.fire("message", { code: 0, speaker_context_id: "ctx" })
    for (let index = 0; index < 50; index++) line.hear(quiet(100))
    sockets[0]!.sentence(0, 1, "第一句", true, 0)
    sockets[0]!.sentence(1, 0, "没说完", false, 3_000)
    sockets[0]!.fire("close")
    for (let index = 0; index < 40; index++) line.hear(quiet(100))
    await vi.advanceTimersByTimeAsync(500)
    await connected(2)
    expect(sockets[1]!.address.searchParams.get("speaker_context_id")).toBe("ctx")
    expect(sockets[1]!.sent).toHaveLength(20)
    expect(gaps).toEqual([[900, 5_000], [5_000, 7_000]])
    sockets[1]!.sentence(0, 1, "接着说", true, 0)
    sockets[0]!.sentence(1, 0, "迟到", true, 3_000)
    expect(words.map(({ text, speaker, startMs }) => [text, speaker, startMs])).toEqual([["第一句", "1", 0], ["没说完", "0", 3_000], ["接着说", "1", 7_000]])
    expect(new Set(words.map(({ id }) => id)).size).toBe(3)
    expect(states).toEqual(["listening", "reconnecting", "listening"])
    line.close()
  })

  it("does not mix up voices when the service starts counting again", async () => {
    const { line, words } = setup()
    line.start()
    await connected(1)
    sockets[0]!.sentence(0, 1, "a", true)
    line.drop()
    await vi.advanceTimersByTimeAsync(500)
    await connected(2)
    sockets[1]!.sentence(0, 1, "b", true)
    expect(words.map(({ speaker }) => speaker)).toEqual(["1", "1-1"])
    line.close()
  })

  it("stops for good when another try cannot help", async () => {
    const { line, states } = setup()
    line.start()
    await connected(1)
    sockets[0]!.fire("message", { code: 4002 })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(states).toEqual(["listening", "failed"])
    expect(sockets).toHaveLength(1)
  })
})

describe("service that takes one file at a time", () => {
  it("cuts at pauses, leaves silence out and never cuts a long speech off", () => {
    const pieces: SpeechPiece[] = []
    const cutter = new SpeechCutter((piece) => pieces.push(piece))
    const all = [quiet(3_000), talk(1_500), quiet(400), talk(1_000), quiet(2_000), talk(60), quiet(1_000), talk(25_000)]
    for (const sound of all) for (let at = 0; at < sound.length; at += 1_111) cutter.push(sound.slice(at, at + 1_111))
    cutter.end()
    expect(pieces).toHaveLength(3)
    expect(pieces[0]!.startMs).toBeGreaterThanOrEqual(2_750)
    expect(pieces[0]!.startMs).toBeLessThanOrEqual(3_000)
    expect(pieces[0]!.endMs).toBeGreaterThanOrEqual(5_900)
    expect(pieces[2]!.startMs).toBe(pieces[1]!.endMs)
    for (const { startMs, endMs, sound } of pieces) expect(sound).toHaveLength((endMs - startMs) * MEETING_BYTES_PER_MS)
  })

  const listen = async (answer: (call: number, form: FormData) => Response | Promise<Response>) => {
    const requests: { form: FormData; headers: Record<string, string> }[] = []
    vi.stubGlobal("fetch", async (_url: string, init: { body: FormData; headers: Record<string, string> }) => { requests.push({ form: init.body, headers: init.headers }); return answer(requests.length, init.body) })
    const heard: HeardWords[] = []
    const missed = vi.fn()
    const lost = vi.fn()
    const line = await openTranscriber(upload, { language: "zh-CN", terms: ["取料"] }, { words: (words) => heard.push(words), missed, lost })
    return { line, requests, heard, missed, lost }
  }

  it("uploads a playable file and passes the extra settings on", async () => {
    const { line, requests, heard } = await listen(() => Response.json({ text: " 自动取料 " }))
    line.hear(talk(1_000))
    await line.finish()
    const { form, headers } = requests[0]!
    expect(Object.fromEntries([...form].filter(([, value]) => typeof value === "string"))).toEqual({ model: "small", language: "zh", response_format: "json", prompt: "取料", temperature: "0" })
    expect(headers).toEqual({ Authorization: "Bearer k" })
    const file = new DataView(await (form.get("file") as File).arrayBuffer())
    expect([file.getUint32(24, true), file.getUint32(40, true)]).toEqual([16_000, file.byteLength - 44])
    expect(heard).toEqual([expect.objectContaining({ speaker: null, text: "自动取料", final: true, startMs: 0 })])
  })

  it("tries a busy service again, marks what it missed and stops at a refusal", async () => {
    const busy = await listen((call) => call < 3 ? new Response("", { status: 503 }) : Response.json({ text: "好" }))
    busy.line.hear(talk(1_000))
    const finished = busy.line.finish()
    await vi.advanceTimersByTimeAsync(5_000)
    await finished
    expect([busy.requests.length, busy.heard.length, busy.missed.mock.calls.length]).toEqual([3, 1, 0])

    const refused = await listen(() => new Response("key k is wrong", { status: 401 }))
    refused.line.hear(talk(1_000))
    await refused.line.finish()
    expect(refused.missed).toHaveBeenCalledTimes(1)
    expect(refused.lost.mock.calls).toEqual([["service answered 401", false]])
  })
})
