import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { CallServerMessage } from "@alook/shared/call-live"
import type { CallSolution } from "@alook/shared/call-model"
import { openMiniCPMTalk } from "./minicpm-talk"
import { openTalk } from "./open-talk"

const service = { url: "wss://live.test/realtime", key: "key" }

class Session extends EventTarget {
  readyState = WebSocket.OPEN
  sent: Record<string, unknown>[] = []
  accept = vi.fn()
  close = vi.fn(() => { this.dispatchEvent(new Event("close")) })

  constructor(readonly address: string) { super() }
  send(data: string) { this.sent.push(JSON.parse(data)) }
  emit(type: string, data: object = {}) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type, ...data }) }))
  }
  inputs() { return this.sent.filter(({ type }) => type === "input.append").map(({ input }) => input) }
}

const sessions: Session[] = []
const options = { language: "zh-CN" as const, history: [], send: vi.fn(), sendSound: vi.fn(), onLost: vi.fn() }

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  sessions.length = 0
  vi.stubGlobal("fetch", (url: string) => {
    const webSocket = new Session(url)
    sessions.push(webSocket)
    return Promise.resolve({ webSocket })
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function call(extra: Partial<Parameters<typeof openMiniCPMTalk>[2]> = {}) {
  const start = openMiniCPMTalk(service, "Case", { passes: true, ...options, ...extra })
  await vi.advanceTimersByTimeAsync(0)
  const first = sessions[0]!
  first.emit("session.queue_done")
  await vi.advanceTimersByTimeAsync(1_100)
  expect(first.sent.map(({ type }) => type)).toEqual(["session.init"])
  first.emit("session.created")
  return { talk: await start, first }
}

it("sends exactly one current image per omni unit and never sends stale frames after sharing ends", async () => {
  const { talk, first } = await call()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(first.inputs()).toEqual([{ input_id: expect.any(String), audio_base64: btoa("\0".repeat(64_000)) }])
  talk.receive({ type: "frame", picture: "first" })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(first.close).toHaveBeenCalledOnce()
  const video = sessions[1]!
  expect(video.address).toContain("mode=omni")
  talk.receive({ type: "reply", text: "来自原会话的回复" })
  expect(video.sent).toHaveLength(1)
  video.emit("session.created")
  expect(video.sent[1]).toMatchObject({ type: "input.standalone_event", content: expect.stringContaining("来自原会话的回复") })
  await vi.advanceTimersByTimeAsync(2_000)
  talk.receive({ type: "frame", picture: "next" })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(video.inputs()).toMatchObject([{ video_frames: ["first"] }, { video_frames: ["first"] }, { video_frames: ["next"] }])
  talk.receive({ type: "blind" })
  await vi.advanceTimersByTimeAsync(250)
  expect(video.close).toHaveBeenCalledOnce()
  video.emit("response.spoken.delta", { steps: [{ kind: "text", text: "late" }] })
  await vi.advanceTimersByTimeAsync(1_000)
  const voice = sessions[2]!
  expect(voice.address).toContain("mode=audio")
  voice.emit("session.created")
  await vi.advanceTimersByTimeAsync(1_000)
  expect(voice.inputs()).toHaveLength(1)
  expect(voice.inputs()[0]).not.toHaveProperty("video_frames")
  expect(video.inputs()).toHaveLength(3)
  expect(options.send.mock.calls).toEqual([[{ type: "clear" }], [{ type: "clear" }]])
  expect(options.onLost).not.toHaveBeenCalled()
  talk.close()
  talk.close()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(voice.close).toHaveBeenCalledOnce()
  expect(voice.sent.at(-1)).toEqual({ type: "session.close" })
  expect(vi.getTimerCount()).toBe(0)
})

it("does not delegate arbitrary functions, malformed calls or repeated requests", async () => {
  const { talk, first } = await call()
  for (const [index, fn] of [
    { name: "shell", arguments: { task: "run" } },
    { name: "ask_chat", arguments: "{" },
    { name: "ask_chat", arguments: { task: " " } },
    { name: "ask_chat", arguments: { task: "A".repeat(1_001) } },
  ].entries()) {
    first.emit("response.tool_call.done", { tool_call_id: String(index), call: fn })
  }
  expect(options.send).not.toHaveBeenCalled()
  expect(first.sent.filter(({ type }) => type === "input.tool_result")).toHaveLength(4)
  for (let i = 0; i < 2; i++) first.emit("response.tool_call.done", { tool_call_id: "ok", call: { name: "ask_chat", arguments: { task: "记录需求" } } })
  expect(options.send.mock.calls).toEqual([[{ type: "asked", id: expect.any(String), text: "记录需求" }], [{ type: "passed", task: expect.any(String), text: "记录需求", quick: "" }]])
  talk.close()
})

it("keeps internal thoughts private, accepts typing and stops playing interrupted turns", async () => {
  const { talk, first } = await call()
  talk.receive({ type: "say", text: "继续" })
  expect(first.sent.at(-1)).toMatchObject({ type: "input.standalone_event", content: expect.stringContaining("继续") })
  first.emit("response.think.delta", { steps: [{ kind: "text", text: "hidden" }] })
  first.emit("response.spoken.delta", { steps: [{ kind: "text", text: "开始" }] })
  talk.receive({ type: "interrupt" })
  first.emit("response.spoken.delta", { steps: [{ kind: "text", text: "late" }], audio: "AAAAPw==" })
  first.emit("response.spoken.end", { reason: "turn_eos", full_text: "开始late" })
  first.emit("response.spoken.end", { reason: "turn_eos", full_text: "下一句" })
  expect(options.send.mock.calls).toEqual([[{ type: "quick", text: "开始" }], [{ type: "clear" }], [{ type: "quick", text: "下一句" }], [{ type: "spoke", text: "下一句" }]])
  expect(options.sendSound).not.toHaveBeenCalled()
  talk.close()
})

it("cancels initialization on hangup and discards late input", async () => {
  const stop = new AbortController()
  const start = openMiniCPMTalk(service, "Case", options, stop.signal)
  await vi.advanceTimersByTimeAsync(0)
  stop.abort()
  await expect(start).rejects.toThrow("did not start")
  sessions[0]!.emit("session.created")
  expect(sessions[0]!.close).toHaveBeenCalledOnce()
  expect(options.onLost).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it("fails once if initialization times out or a running service closes", async () => {
  const start = expect(openMiniCPMTalk(service, "Case", options)).rejects.toThrow("did not start")
  await vi.advanceTimersByTimeAsync(8_001)
  await start
  expect(sessions[0]!.close).toHaveBeenCalledOnce()
  sessions.length = 0
  const { first } = await call()
  first.emit("session.closed", { reason: "worker_removed" })
  first.dispatchEvent(new Event("error"))
  expect(options.onLost).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it("does not keep a startup backlog or replay old sound after switching", async () => {
  const { talk, first } = await call()
  talk.hear(new Uint8Array(96_000).fill(12))
  talk.hear(new Uint8Array(48_000))
  await vi.advanceTimersByTimeAsync(1_000)
  const silence = btoa("\0".repeat(64_000))
  const sound = (session: Session) => (session.inputs().at(-1) as { audio_base64: string }).audio_base64
  expect(sound(first) === silence).toBe(true)
  first.emit("response.spoken.delta", { audio: "AAAAPw==" })
  talk.receive({ type: "frame", picture: "A" })
  await vi.advanceTimersByTimeAsync(2_000)
  expect(options.send).toHaveBeenCalledWith({ type: "clear" })
  talk.hear(new Uint8Array(96_000).fill(12))
  sessions[1]!.emit("session.created")
  talk.hear(new Uint8Array(48_000))
  await vi.advanceTimersByTimeAsync(1_000)
  expect(sound(sessions[1]!) === silence).toBe(true)
  talk.close()
})

it.each(["slot_eos", "slot_end", "next unit"])("resumes after an interrupt at %s", async (reason) => {
  const { talk, first } = await call()
  first.emit("response.spoken.delta", { audio: "AAAAPw==" })
  talk.receive({ type: "interrupt" })
  first.emit("response.spoken.delta", { audio: "AAAAPw==" })
  expect(options.sendSound).toHaveBeenCalledOnce()
  if (reason === "next unit") first.emit("response.unit.started", { standalone_events: [{ event_id: first.sent.at(-1)!.event_id }] })
  else first.emit("response.spoken.end", { reason })
  first.emit("response.spoken.delta", { audio: "AAAAPw==" })
  expect(options.sendSound).toHaveBeenCalledTimes(2)
  talk.close()
})

it("deduplicates a replay after a mode change without swallowing a different task with the same local ID", async () => {
  const { talk, first } = await call()
  const request = (session: Session, task: string) => session.emit("response.tool_call.done", {
    tool_call_id: "tc_000002", call: { name: "ask_chat", arguments: { task } },
  })
  request(first, "任务一")
  talk.receive({ type: "frame", picture: "A" })
  await vi.advanceTimersByTimeAsync(1_000)
  sessions[1]!.emit("session.created")
  request(sessions[1]!, "任务一")
  expect(sessions[1]!.sent.at(-1)).toMatchObject({ type: "input.tool_result", content: expect.stringContaining("Delivery unconfirmed") })
  talk.receive({ type: "blind" })
  await vi.advanceTimersByTimeAsync(1_000)
  sessions[2]!.emit("session.created")
  request(sessions[2]!, "任务二")
  expect(options.send.mock.calls.map(([m]) => m).filter((m) => m.type === "passed").map((m) => m.text)).toEqual(["任务一", "任务二"])
  talk.close()
})

it("replaces a camera with a screen without sending an old frame, cutting playback or restarting omni", async () => {
  const { talk } = await call()
  talk.receive({ type: "frame", picture: "camera" })
  await vi.advanceTimersByTimeAsync(300)
  const video = sessions[1]!
  video.emit("session.created")
  await vi.advanceTimersByTimeAsync(1_690)
  expect(video.inputs()).toMatchObject([{ video_frames: ["camera"] }])
  options.send.mockClear()
  talk.receive({ type: "blind" })
  await vi.advanceTimersByTimeAsync(80)
  expect(video.inputs()).toHaveLength(1)
  talk.receive({ type: "frame", picture: "screen" })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(video.inputs()).toMatchObject([{ video_frames: ["camera"] }, { video_frames: ["screen"] }])
  expect(video.close).not.toHaveBeenCalled()
  expect(sessions).toHaveLength(2)
  expect(options.send).not.toHaveBeenCalled()
  talk.close()
})

function samples(session: Session, index: number) {
  const encoded = (session.inputs()[index] as { audio_base64: string }).audio_base64
  const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
  return new Float32Array(bytes.buffer)
}

it("keeps all 25 microphone frames across a late 9/16 split and spaces the next unit", async () => {
  const { first, talk } = await call()
  const frame = (n: number) => talk.hear(new Uint8Array(new Int16Array(1_920).fill(n * 512).buffer))
  for (let i = 1; i <= 9; i++) frame(i)
  await vi.advanceTimersByTimeAsync(1_280)
  expect(first.inputs()).toHaveLength(0)
  for (let i = 10; i <= 16; i++) frame(i)
  expect(first.inputs()).toHaveLength(1)
  for (let i = 17; i <= 25; i++) {
    await vi.advanceTimersByTimeAsync(80)
    frame(i)
  }
  expect(first.inputs()).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(200)
  expect(first.inputs()).toHaveLength(2)
  const stream = [...samples(first, 0), ...samples(first, 1)]
  for (let i = 0; i < 25; i++) expect(stream[i * 1_280 + 640]).toBe((i + 1) / 64)
  talk.close()
})

it("flushes a partial second on a bounded deadline and cancels delayed sends on hangup", async () => {
  const { first, talk } = await call()
  talk.hear(new Uint8Array(new Int16Array(12_000).fill(8_192).buffer))
  await vi.advanceTimersByTimeAsync(1_319)
  expect(first.inputs()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(first.inputs()).toHaveLength(1)
  const pcm = samples(first, 0)
  expect(pcm[7_999]).toBe(0.25)
  expect(pcm[8_000]).toBe(0)
  talk.hear(new Uint8Array(3_840))
  await vi.advanceTimersByTimeAsync(1_000)
  talk.close()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(first.inputs()).toHaveLength(1)
  expect(vi.getTimerCount()).toBe(0)
})

it("does not send the last image when delayed microphone data arrives after withdrawal", async () => {
  const { talk } = await call()
  talk.receive({ type: "frame", picture: "sensitive" })
  await vi.advanceTimersByTimeAsync(300)
  const video = sessions[1]!
  video.emit("session.created")
  talk.hear(new Uint8Array(42_240))
  await vi.advanceTimersByTimeAsync(710)
  talk.receive({ type: "blind" })
  talk.hear(new Uint8Array(7_680))
  await vi.advanceTimersByTimeAsync(270)
  expect(video.inputs()).toHaveLength(0)
  expect(video.close).toHaveBeenCalledOnce()
  expect(sessions[2]!.address).toContain("mode=audio")
  talk.close()
})

it("keeps the first syllables when seven microphone frames arrived during setup", async () => {
  const { first, talk } = await call()
  const frame = (n: number) => talk.hear(new Uint8Array(new Int16Array(1_920).fill(n * 512).buffer))
  for (let i = 1; i <= 7; i++) frame(i)
  for (let i = 8; i <= 19; i++) {
    await vi.advanceTimersByTimeAsync(80)
    frame(i)
  }
  await vi.advanceTimersByTimeAsync(40)
  expect(first.inputs()).toHaveLength(1)
  expect(samples(first, 0)[640]).toBe(1 / 64)
  talk.close()
})

it("keeps the end of the sound that comes after a turn, and does not take it for the next answer", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve })
  const tail = (unit?: number) => first.emit("response.spoken.delta", { steps: [], audio: "AAAAPw==", unit_index: unit })
  for (const [index, unit] of [7, undefined].entries()) {
    options.sendSound.mockClear()
    first.emit("response.spoken.delta", { steps: [{ kind: "text", text: "一百度。" }], audio: "AAAAPw==", unit_index: unit })
    first.emit("response.spoken.end", { reason: "turn_eos", full_text: "一百度。", unit_index: unit })
    question(first, `q${index}`, { words: "盐水呢", task: "盐水几度沸腾" })
    await answer("稍高一点。")
    arrives(first, events(first).at(-1)!)
    options.send.mockClear()
    tail(unit)
    expect(options.sendSound).toHaveBeenCalledTimes(2)
    expect(options.send).not.toHaveBeenCalled()
    first.emit("response.spoken.delta", { steps: [{ kind: "text", text: "稍高" }], audio: "AAAAPw==", unit_index: unit && unit + 2 })
    expect(messages()).toEqual([{ type: "quick", text: "稍高一点。" }])
    first.emit("response.spoken.end", { reason: "turn_eos", full_text: "稍高", unit_index: unit && unit + 2 })
    // Whoever cuts in does not hear it.
    talk.receive({ type: "interrupt" })
    tail(unit && unit + 2)
    expect(options.sendSound).toHaveBeenCalledTimes(3)
  }
  talk.close()
})

it("asks the original chat for verification once and returns its reply separately", async () => {
  const { first, talk } = await call()
  expect(first.sent[0]).toMatchObject({ type: "session.init", payload: { config: { decoding_policy: "constrained_decoding" }, system: {
    segments: [{ text: expect.stringContaining("Alook") }],
    tools: [{ function: { name: "ask_chat", description: expect.stringMatching(/版本|version/i) } }],
  } } })
  const task = "核实当前 Alook 版本"
  const request = { tool_call_id: "v1", call: { name: "ask_chat", arguments: { task } } }
  first.emit("response.tool_call.done", request)
  first.emit("response.tool_call.done", request)
  expect(options.send.mock.calls).toEqual([[{ type: "asked", id: expect.any(String), text: task }], [{ type: "passed", task: expect.any(String), text: task, quick: "" }]])
  expect(first.sent.at(-1)).toMatchObject({ type: "input.tool_result", tool_call_id: "v1", content: expect.stringMatching(/wait|等待/i) })
  talk.receive({ type: "reply", text: "已核实，测试版为 1.2.3。" })
  expect(first.sent.at(-1)).toMatchObject({ type: "input.standalone_event", content: expect.stringContaining("1.2.3") })
  talk.close()
})

it("marks a question that came while it was answering already, or right after", async () => {
  const { first, talk } = await call()
  const asked = () => options.send.mock.calls.flatMap(([message]) => message.type === "asked" ? [message.late ?? false] : [])
  const ask = (id: string) => first.emit("response.tool_call.done", { tool_call_id: id, call: { name: "ask_chat", arguments: { task: `做第${id}件事` } } })
  const speak = (text: string) => {
    first.emit("response.unit.started", {})
    first.emit("response.spoken.delta", { steps: [{ kind: "text", text }], audio: "AAAAPw==" })
  }
  ask("一")
  speak("好的")
  ask("二")
  first.emit("response.spoken.end", { reason: "turn_eos", full_text: "好的" })
  expect(asked()).toEqual([false, false])
  // What it says now is no longer about the last request.
  speak("好，我这就去办")
  ask("三")
  first.emit("response.spoken.end", { reason: "turn_eos", full_text: "好，我这就去办" })
  speak("好的")
  first.emit("response.spoken.end", { reason: "turn_eos", full_text: "好的" })
  speak("来了")
  first.emit("response.spoken.end", { reason: "turn_eos", full_text: "来了" })
  await vi.advanceTimersByTimeAsync(1_000)
  ask("四")
  await vi.advanceTimersByTimeAsync(1_000)
  ask("五")
  expect(asked()).toEqual([false, false, true, true, false])
  talk.close()
})

function thinking() {
  const answers: ((solution: CallSolution) => void)[] = []
  const solve = vi.fn((_question: object, _signal: AbortSignal, _onSearch: () => void) => new Promise<CallSolution>((resolve) => { answers.push(resolve) }))
  /** Null when a bot has to take over. */
  const answer = async (solution: string | CallSolution | null) => {
    answers.shift()!(solution === null ? { act: "pass" } : typeof solution === "string" ? { act: "answer", text: solution } : solution)
    await vi.advanceTimersByTimeAsync(0)
  }
  return { solve, answer }
}
const question = (session: Session, id: string, args: object) => session.emit("response.tool_call.done", { tool_call_id: id, call: { name: "ask_chat", arguments: args } })
const messages = () => options.send.mock.calls.map(([message]) => message as { type: string; text?: string })
type Given = { type: string; event_id: string; content: string }
/** What the model was given to say: as an event, or as the result of its own call. */
const events = (session: Session) => (session.sent as (Given & { tool_call_id: string })[]).flatMap((one): Given[] =>
  one.type === "input.standalone_event" ? [one] : one.type === "input.tool_result" && !one.content.startsWith("Received.") ? [{ ...one, event_id: one.tool_call_id }] : [])
/** The second in which the model gets it. */
const arrives = (session: Session, { type, event_id }: Given) => session.emit("response.unit.started", type === "input.tool_result" ? { tool_events: [{ tool_call_id: event_id }] } : { standalone_events: [{ event_id }] })

it("lets the quick mind answer in the caller's words, keeps its text on screen and does not wake the bot", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve, history: [{ role: "user", text: "说说水" }] })
  question(first, "q1", { words: "它几度开", task: "水几度沸腾" })
  expect(solve).toHaveBeenCalledWith({ words: "它几度开", task: "水几度沸腾", history: [{ role: "user", text: "说说水" }], pictures: [], bots: [{ id: "", name: "Case" }], open: [], named: false }, expect.any(AbortSignal), expect.any(Function))
  // The answer is the result of its call, so there is none before.
  expect(first.sent).toHaveLength(1)
  await answer("水在100度沸腾。")
  expect(first.sent.at(-1)).toMatchObject({ type: "input.tool_result", tool_call_id: "q1", content: expect.stringContaining("水在100度沸腾。") })
  expect(messages()).toEqual([{ type: "asked", id: expect.any(String), text: "它几度开" }, { type: "settled", text: "它几度开", quick: "水在100度沸腾。" }])
  const [event] = events(first)
  expect(event!.content).toContain("水在100度沸腾。")
  arrives(first, event!)
  first.emit("response.spoken.delta", { steps: [{ kind: "text", text: "水大概100度开" }], audio: "AAAAPw==" })
  first.emit("response.spoken.end", { reason: "turn_eos", full_text: "水大概100度开" })
  expect(messages().slice(2)).toEqual([{ type: "quick", text: "水在100度沸腾。" }])
  expect(options.sendSound).toHaveBeenCalledOnce()
  expect(events(first)).toHaveLength(1)
  first.emit("response.spoken.delta", { steps: [{ kind: "text", text: "还有吗" }] })
  expect(messages().at(-1)).toEqual({ type: "quick", text: "还有吗" })
  talk.close()
})

it("hands the self-contained request to the bot once when the quick mind cannot answer or fails", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve })
  for (const _ of [1, 2]) question(first, "q1", { words: "标题颜色不对", task: "把标题改成蓝色" })
  expect(solve).toHaveBeenCalledOnce()
  expect(messages().some(({ type }) => type === "passed")).toBe(false)
  await answer(null)
  solve.mockRejectedValueOnce(new Error("offline"))
  question(first, "q2", { task: "查日志" })
  await vi.advanceTimersByTimeAsync(0)
  expect(messages().filter(({ type }) => type === "passed").map(({ text }) => text)).toEqual(["把标题改成蓝色", "查日志"])
  expect(messages().some(({ type }) => type === "settled")).toBe(false)
  talk.close()
})

it("does not speak an answer after an interrupt, but shows it and still hands work over", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve })
  question(first, "q1", { words: "为什么", task: "为什么" })
  question(first, "q2", { words: "改了它", task: "改了它" })
  talk.receive({ type: "interrupt" })
  await answer("因为。")
  await answer(null)
  expect(events(first)).toHaveLength(1)
  // The model does not wait for them any longer.
  expect(first.sent.slice(-2)).toMatchObject(["q1", "q2"].map((id) => ({ type: "input.tool_result", tool_call_id: id, content: expect.stringContaining("Say nothing") })))
  expect(messages().map(({ type }) => type)).toEqual(["asked", "asked", "clear", "settled", "passed"])
  talk.close()
})

it("sends typed words to the quick mind, speaks the answer after a mode change and stops thinking on hangup", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve })
  talk.receive({ type: "say", text: "这是什么" })
  expect(solve.mock.calls[0]![0]).toMatchObject({ words: "这是什么", task: "这是什么" })
  talk.receive({ type: "frame", picture: "A" })
  await vi.advanceTimersByTimeAsync(300)
  await answer("电容。")
  expect(events(first)).toHaveLength(0)
  sessions[1]!.emit("session.created")
  expect(events(sessions[1]!)[0]!.content).toContain("电容。")
  talk.receive({ type: "say", text: "再看看" })
  expect(solve.mock.calls[1]![0]).toMatchObject({ pictures: ["A"] })
  talk.receive({ type: "blind" })
  await vi.advanceTimersByTimeAsync(300)
  talk.receive({ type: "say", text: "算了" })
  await answer("不用念")
  await answer("也不用念")
  talk.receive({ type: "interrupt" })
  sessions[2]!.emit("session.created")
  expect(events(sessions[2]!).map(({ content }) => content)).toEqual([expect.stringContaining("interrupted")])
  talk.receive({ type: "say", text: "再说" })
  talk.close()
  expect(solve.mock.calls[3]![1].aborted).toBe(true)
  options.send.mockClear()
  await answer("晚了")
  expect(options.send).not.toHaveBeenCalled()
})

it("takes the words for the request when they say it all, and gives the answer of an earlier session as an event", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve, bots })
  expect(first.sent[0]).toMatchObject({ payload: { system: { tools: [{ function: { parameters: { properties: { words: {}, task: {} }, required: ["words"] } } }] } } })
  question(first, "q1", { words: "水几度沸腾", task: " " })
  expect(solve.mock.lastCall![0]).toMatchObject({ words: "水几度沸腾", task: "水几度沸腾" })
  talk.receive({ type: "frame", picture: "A" })
  await vi.advanceTimersByTimeAsync(300)
  sessions[1]!.emit("session.created")
  await answer("一百度。")
  expect(sessions[1]!.sent.at(-1)).toMatchObject({ type: "input.standalone_event", content: expect.stringContaining("一百度。") })
  question(sessions[1]!, "q2", { words: "帮我查一下票价" })
  expect(passed()).toEqual([{ type: "passed", task: expect.any(String), bot: { id: "main", name: "Fern" }, text: "帮我查一下票价", quick: "" }])
  talk.close()
})

const promptOf = (session: Session) => (session.sent[0] as { payload: { system: { segments: { text: string }[] } } }).payload.system.segments[0]!.text

it("knows what the owner keeps for calls, and takes the talk along when the camera comes on", async () => {
  const history = Array.from({ length: 10 }, (_, at) => ({ role: "user" as const, text: `旧${at}。` }))
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve, history, memory: "叫我小林" })
  expect(promptOf(first)).toContain("<memory>\n叫我小林\n</memory>")
  expect(promptOf(first)).toContain("旧4。")
  expect(promptOf(first)).not.toContain("旧3。")
  for (let at = 0; at < 4; at++) {
    question(first, `q${at}`, { words: `问${at}。`, task: `问${at}。` })
    await answer(`答${at}。`)
  }
  talk.receive({ type: "frame", picture: "A" })
  await vi.advanceTimersByTimeAsync(300)
  sessions[1]!.emit("session.queue_done")
  await vi.advanceTimersByTimeAsync(1_100)
  expect(promptOf(sessions[1]!)).toContain("叫我小林")
  expect(promptOf(sessions[1]!)).toContain("问0。")
  expect(promptOf(sessions[1]!)).not.toContain("旧9。")
  talk.close()
})

it("tells what the model said by itself, but not what it only passed on", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve })
  const speak = (text: string, event?: { event_id: string }) => {
    first.emit("response.unit.started", { standalone_events: event ? [event] : [] })
    first.emit("response.spoken.delta", { steps: [{ kind: "text", text }], audio: "AAAAPw==" })
    first.emit("response.spoken.end", { reason: "turn_eos", full_text: text })
  }
  const spoke = () => messages().filter(({ type }) => type === "spoke").map(({ text }) => text)
  first.emit("response.spoken.end", { reason: "listen" })
  speak("舞台上有一排乐手。")
  expect(spoke()).toEqual(["舞台上有一排乐手。"])
  question(first, "q1", { words: "台上演的什么", task: "台上在演什么" })
  await answer(null)
  speak("我查一下。")
  talk.receive({ type: "reply", text: "是春之祭。" })
  speak("查到了，是春之祭。", events(first).at(-1))
  expect(spoke()).toHaveLength(1)
  speak("灯光变红了。")
  expect(spoke()).toEqual(["舞台上有一排乐手。", "灯光变红了。"])
  talk.close()
})

const bots = [{ id: "main", name: "Fern" }, { id: "lin", name: "小林" }]
const passed = () => options.send.mock.calls.flatMap(([message]: [CallServerMessage]) => message.type === "passed" ? [message] : [])
const told = () => options.send.mock.calls.flatMap(([message]: [CallServerMessage]) => message.type === "told" ? [message.id] : [])
/** The model begins to say what came with this event. */
const begins = (session: Session, event = events(session).at(-1)!, text = "好") => {
  arrives(session, event)
  session.emit("response.spoken.delta", { steps: [{ kind: "text", text }], audio: "AAAAPw==" })
}

it("passes a plain order on without thinking, to the bot that was named, and says who has it", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve, bots })
  question(first, "q1", { words: "让小林查一下这个节目", task: "查画面里节目的名字" })
  expect(solve).not.toHaveBeenCalled()
  expect(passed()).toEqual([{ type: "passed", task: expect.any(String), bot: { id: "lin", name: "小林" }, text: "查画面里节目的名字", words: "让小林查一下这个节目", quick: "" }])
  expect(first.sent.at(-1)).toMatchObject({ type: "input.tool_result", tool_call_id: "q1", content: expect.stringContaining("sent it to 小林") })
  expect(options.send.mock.calls[0]![0]).toEqual({ type: "asked", id: passed()[0]!.task, text: "让小林查一下这个节目" })

  // Asked again meanwhile, it is only told how far it is.
  question(first, "q2", { words: "帮我查查这是什么节目", task: "查节目" })
  expect(solve.mock.lastCall![0]).toMatchObject({ open: [{ id: passed()[0]!.task, bot: "lin", text: "查画面里节目的名字" }] })
  await answer({ act: "same" })
  expect(passed()).toHaveLength(1)
  expect(events(first).at(-1)!.content).toContain("已经发给小林了，还没有结果")
  // What the mind makes up instead of looking is not good enough.
  question(first, "q3", { words: "再上网搜一下明天的天气", task: "明天的天气" })
  await answer("明天晴。")
  expect(passed().map(({ bot }) => bot!.id)).toEqual(["lin", "main"])

  question(first, "q4", { words: "天气不用了", task: "不用查天气" })
  await answer({ act: "drop", tasks: [passed()[1]!.task] })
  expect(messages()).toContainEqual({ type: "dropped", tasks: [passed()[1]!.task] })
  question(first, "q4b", { words: "先别弄", task: "先别弄" })
  await answer({ act: "drop", tasks: [] })
  expect(messages().at(-1)).toMatchObject({ type: "settled", quick: "你说的是哪一件不要了？" })
  const before = events(first).length
  talk.receive({ type: "reply", id: "r2", text: "明天有雨", tasks: [passed()[1]!.task] })
  expect(told()).toEqual(["r2"])
  expect(events(first)).toHaveLength(before)
  // What was to be said before comes first.
  for (let i = 0; i < 3; i++) {
    begins(first, events(first).filter(({ content }) => content.startsWith("Tell the caller this answer")).at(-1))
    first.emit("response.spoken.end", { reason: "turn_eos" })
    await vi.advanceTimersByTimeAsync(1_000)
  }
  talk.receive({ type: "reply", id: "r1", text: "叫《秧BOT》", tasks: [passed()[0]!.task] })
  expect(events(first).at(-1)!.content).toMatch(/小林 has finished .*秧BOT/s)
  expect(told()).toEqual(["r2"])
  begins(first)
  expect(told()).toEqual(["r2", "r1"])
  question(first, "q5", { words: "嗯", task: "嗯" })
  expect(solve.mock.lastCall![0]).toMatchObject({ open: [] })
  await answer({ act: "silent" })
  expect(messages().at(-1)).toEqual({ type: "settled", text: "嗯", quick: "" })
  talk.close()
})

it("tells a result again in the next session when the camera came on before it was begun, and only then", async () => {
  const { solve } = thinking()
  const { first, talk } = await call({ solve, bots })
  talk.receive({ type: "reply", id: "r1", text: "叫《秧BOT》" })
  first.emit("response.unit.started", { standalone_events: [{ event_id: events(first)[0]!.event_id }] })
  talk.receive({ type: "frame", picture: "A" })
  await vi.advanceTimersByTimeAsync(300)
  sessions[1]!.emit("session.created")
  expect(events(sessions[1]!).map(({ content }) => content)).toEqual([expect.stringContaining("秧BOT")])
  expect(told()).toEqual([])
  begins(sessions[1]!)
  expect(told()).toEqual(["r1"])
  // Cut off while it was being told: the text stays on the screen.
  talk.receive({ type: "interrupt" })
  talk.receive({ type: "blind" })
  await vi.advanceTimersByTimeAsync(300)
  sessions[2]!.emit("session.created")
  expect(events(sessions[2]!)).toEqual([])
  talk.close()
})

it("goes on in a new session when the model does not begin to tell a result, but not into the caller's words", async () => {
  const { solve } = thinking()
  const { first, talk } = await call({ solve, bots })
  const speak = async (seconds: number) => {
    for (let i = 0; i < seconds * 10; i++) {
      talk.hear(new Uint8Array(new Int16Array(2_400).fill(3_000).buffer))
      await vi.advanceTimersByTimeAsync(100)
    }
  }
  talk.receive({ type: "reply", id: "r1", text: "叫《秧BOT》" })
  await speak(10)
  expect(sessions).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(3_000)
  expect(sessions).toHaveLength(2)
  sessions[1]!.emit("session.created")
  expect(events(sessions[1]!)[0]!.content).toContain("秧BOT")
  // Once is enough, and the next one does not wait for it for ever.
  talk.receive({ type: "reply", id: "r2", text: "明天有雨" })
  expect(events(sessions[1]!)).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(8_500)
  expect(sessions).toHaveLength(2)
  expect(first.close).toHaveBeenCalledOnce()
  expect(events(sessions[1]!).at(-1)!.content).toContain("明天有雨")
  begins(sessions[1]!)
  expect(told()).toEqual(["r2"])
  talk.close()
})

it("keeps a result that comes while something else is stopped, and mentions a long wait once", async () => {
  const { solve } = thinking()
  const { first, talk } = await call({ solve, bots, open: [{ id: "t0", text: "改标题", bot: "lin", seconds: 40 }] })
  question(first, "q1", { words: "帮我查一下", task: "查天气" })
  await vi.advanceTimersByTimeAsync(0)
  // The first of them was open before, and has been mentioned by then.
  expect(solve).toHaveBeenCalledOnce()
  talk.close()

  sessions.length = 0
  options.send.mockClear()
  const next = await call({ solve, bots })
  question(next.first, "q1", { words: "帮我查一下", task: "查天气" })
  await vi.advanceTimersByTimeAsync(45_000)
  // This page does not tell how far the bot is.
  expect(events(next.first).filter(({ content }) => content.includes("there is no result yet"))).toHaveLength(1)
  expect(events(next.first).filter(({ content }) => content.includes("still working"))).toEqual([])
  next.first.emit("response.spoken.delta", { steps: [{ kind: "text", text: "刚才说到" }] })
  next.talk.receive({ type: "reply", id: "r1", text: "明天有雨", tasks: [passed()[0]!.task] })
  next.talk.receive({ type: "interrupt" })
  // The model has it already, and would say it twice if it came again.
  expect(events(next.first).slice(-2).map(({ content }) => content)).toEqual([expect.stringContaining("明天有雨"), expect.stringContaining("interrupted")])
  begins(next.first, events(next.first).at(-2))
  expect(told()).toEqual(["r1"])
  // Mostly it drops the result, and then a new session tells it soon.
  next.first.emit("response.spoken.end", { reason: "turn_eos" })
  next.talk.receive({ type: "reply", id: "r2", text: "叫《秧BOT》" })
  next.talk.receive({ type: "interrupt" })
  await vi.advanceTimersByTimeAsync(4_500)
  expect(sessions).toHaveLength(2)
  sessions[1]!.emit("session.created")
  expect(events(sessions[1]!)[0]!.content).toContain("秧BOT")
  next.talk.close()
})

/** A call in which 小林 got something to do, on a page that tells how far the bots are. */
async function given(extra: Partial<Parameters<typeof openMiniCPMTalk>[2]> = {}) {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve, bots, states: true, ...extra })
  const ask = (id: string, words: string, task = words) => {
    talk.hear(new Uint8Array(new Int16Array(480).fill(3_000).buffer))
    question(first, id, { words, task })
  }
  const heard = () => events(first).map(({ content }) => content)
  const progress = (stage: "waiting" | "busy" | "begun" | "stopped" | "away", away: string[] = []) => {
    talk.receive({ type: "progress", tasks: passed().slice(-1).map(({ task }) => ({ id: task, stage })), away })
  }
  return { first, talk, solve, answer, ask, heard, progress }
}
const WORKS = /(?<!not say that \S* ?)(?:is (?:still )?working on it|is on it)|还在办/

it("says that a request is being worked on only once the bot has begun", async () => {
  const { talk, answer, ask, heard, progress } = await given()
  ask("q1", "让小林查一下这个节目", "查节目")
  expect(heard()).toEqual([expect.stringContaining("you have sent it to 小林")])
  progress("waiting")
  await vi.advanceTimersByTimeAsync(5_000)
  ask("q2", "查好了没")
  await answer({ act: "same" })
  expect(heard().at(-1)).toContain("已经发给小林了，还没有开始办。")
  expect(heard().at(-1)).not.toContain("要不要")
  begins(sessions[0]!)
  sessions[0]!.emit("response.spoken.end", { reason: "turn_eos" })
  await vi.advanceTimersByTimeAsync(14_000)
  expect(heard()).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(3_000)
  expect(heard().at(-1)).toMatch(/has not begun with it.*ask whether Fern shall do it instead.*ask_chat/s)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(heard()).toHaveLength(3)
  expect(heard().filter((content) => WORKS.test(content))).toEqual([])

  progress("begun")
  await vi.advanceTimersByTimeAsync(2_000)
  expect(heard().slice(3)).toEqual([expect.stringContaining("has begun with \"查节目\" now")])
  ask("q3", "现在呢")
  await answer({ act: "same" })
  expect(heard().at(-1)).toContain("小林还在办")
  progress("stopped")
  ask("q4", "现在呢")
  await answer({ act: "same" })
  expect(messages().at(-1)).toMatchObject({ type: "settled", quick: "小林停下来了，还没有给结果。要不要换Fern来办？" })
  talk.close()
})

it("mentions once that a bot is still at it, without asking for another one", async () => {
  const { talk, ask, heard, progress } = await given()
  ask("q1", "让小林查一下这个节目", "查节目")
  progress("begun")
  await vi.advanceTimersByTimeAsync(18_000)
  expect(heard()).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(heard().slice(1)).toEqual([expect.stringMatching(/小林 is still working on it. Do not guess the result.$/)])
  talk.close()
})

it("says at once that a bot cannot be reached, but not when that lasts only for a moment", async () => {
  const { talk, answer, ask, heard, progress } = await given()
  talk.receive({ type: "progress", tasks: [], away: ["lin"] })
  ask("q1", "让小林查一下这个节目", "查节目")
  expect(heard()).toEqual([expect.stringMatching(/cannot be reached now.*whether Fern shall do it instead/s)])
  progress("away", ["lin"])
  await vi.advanceTimersByTimeAsync(40_000)
  expect(heard()).toHaveLength(1)
  progress("begun")
  await vi.advanceTimersByTimeAsync(2_000)
  expect(heard().slice(1)).toEqual([expect.stringContaining("has begun")])

  ask("q2", "让小林改一下标题", "改标题")
  await answer(null)
  progress("begun")
  await vi.advanceTimersByTimeAsync(2_000)
  progress("away", ["lin"])
  await vi.advanceTimersByTimeAsync(3_000)
  progress("begun")
  await vi.advanceTimersByTimeAsync(8_000)
  expect(heard()).toHaveLength(3)
  progress("away", ["lin"])
  await vi.advanceTimersByTimeAsync(7_000)
  expect(heard().slice(3)).toEqual([expect.stringMatching(/cannot be reached now, so "改标题" has to wait/)])
  talk.close()
})

it("gives a request to another bot when the caller agrees, and no longer waits for the first", async () => {
  const wang = { id: "wang", name: "小王" }
  const { talk, solve, ask, heard, progress } = await given({ bots: [...bots, wang] })
  ask("q1", "让小林查一下这个节目")
  progress("waiting")
  const task = passed()[0]!.task
  await vi.advanceTimersByTimeAsync(22_000)
  expect(heard().at(-1)).toContain("whether Fern还是小王 shall do it instead")
  ask("q3", "好，换小王吧")
  expect(solve).not.toHaveBeenCalled()
  expect(passed()[1]).toEqual({ type: "passed", task: expect.any(String), bot: wang, text: "查一下这个节目", words: "好，换小王吧", quick: "", instead: task })
  expect(heard().at(-1)).toContain("sent it to 小王")
  const before = heard().length
  talk.receive({ type: "reply", id: "r1", text: "叫《秧BOT》", tasks: [task] })
  expect(told()).toEqual(["r1"])
  expect(heard()).toHaveLength(before)
  talk.receive({ type: "reply", id: "r2", text: "叫《秧BOT》", tasks: [passed()[1]!.task] })
  expect(heard().at(-1)).toMatch(/小王 has finished "查一下这个节目".*秧BOT/s)
  talk.close()
})

it("thinks about an answer to the offer that is not plain, and about anything else meanwhile", async () => {
  const { talk, solve, answer, ask, progress } = await given()
  ask("q1", "让小林查一下这个节目", "查节目")
  progress("waiting")
  await vi.advanceTimersByTimeAsync(22_000)
  ask("q2", "让Fern查一下明天的天气")
  expect(solve).toHaveBeenCalledOnce()
  await answer({ act: "pass" })
  expect(passed().at(-1)).toMatchObject({ bot: bots[0], text: "让Fern查一下明天的天气" })
  expect(passed().at(-1)).not.toHaveProperty("instead")
  ask("q3", "别等了，找个有空的")
  expect(solve.mock.lastCall![0]).toMatchObject({ offered: passed()[0]!.task, open: [{ id: passed()[0]!.task, stage: "waiting" }, {}] })
  await answer({ act: "move" })
  expect(passed().at(-1)).toMatchObject({ bot: bots[0], text: "查节目", words: "别等了，找个有空的", instead: passed()[0]!.task })
  talk.close()
})

it("does not move a request while nobody has answered the offer", async () => {
  const { first, talk, solve, ask, progress } = await given()
  ask("q1", "让小林查一下这个节目")
  progress("waiting")
  await vi.advanceTimersByTimeAsync(22_000)
  question(first, "q2", { words: "Fern来查一下这个节目", task: "查一下这个节目" })
  expect(solve).not.toHaveBeenCalled()
  expect(passed()).toHaveLength(1)
  ask("q3", "好")
  expect(passed()[1]).toMatchObject({ bot: bots[0], instead: passed()[0]!.task })
  talk.close()
})

it("does not take its own question which bot shall do it for the answer", async () => {
  const wang = { id: "wang", name: "小王" }
  const { talk, solve, ask, progress } = await given({ bots: [...bots, wang] })
  ask("q1", "让小林查一下这个节目")
  progress("waiting")
  await vi.advanceTimersByTimeAsync(22_000)
  ask("q2", "Fern还是小王来查一下这个节目")
  expect(solve).not.toHaveBeenCalled()
  expect(passed()).toHaveLength(1)
  expect(sessions[0]!.sent.at(-1)).toMatchObject({ type: "input.tool_result", tool_call_id: "q2" })
  ask("q3", "好")
  expect(passed()[1]).toMatchObject({ bot: bots[0], instead: passed()[0]!.task })
  talk.close()
})

it("does not take a yes to something else for the offer once the caller has refused it", async () => {
  const { talk, solve, answer, ask, progress } = await given()
  ask("q1", "让小林查一下这个节目", "查节目")
  progress("waiting")
  await vi.advanceTimersByTimeAsync(22_000)
  ask("q2", "不用换")
  await answer({ act: "say", text: "好，那就再等等。" })
  ask("q3", "嗯")
  expect(solve).toHaveBeenCalledTimes(2)
  expect(passed()).toHaveLength(1)
  talk.close()
})

it("does not offer a bot that cannot be reached either, and forgets an offer that nobody answered", async () => {
  const { talk, solve, answer, ask, heard, progress } = await given()
  ask("q1", "让小林查一下这个节目", "查节目")
  progress("waiting", ["main"])
  await vi.advanceTimersByTimeAsync(22_000)
  expect(heard().at(-1)).toMatch(/has not begun with it/)
  expect(heard().at(-1)).not.toContain("instead")
  progress("waiting")
  ask("q2", "好了没有")
  expect(solve.mock.lastCall![0].offered).toBeUndefined()
  await answer({ act: "same" })
  expect(messages().at(-1)).toMatchObject({ quick: "已经发给小林了，还没有开始办。要不要换Fern来办？" })
  ask("q3", "别等了，换一个")
  expect(solve.mock.lastCall![0].offered).toBe(passed()[0]!.task)
  progress("waiting", ["main"])
  await answer({ act: "move" })
  // Fern has gone meanwhile.
  expect(passed()).toHaveLength(1)
  expect(messages().at(-1)).toMatchObject({ type: "settled", quick: "已经发给小林了，还没有开始办。" })
  for (let i = 0; i < 61; i++) {
    const session = sessions.at(-1)!
    session.emit("session.created")
    const last = events(session).at(-1)
    if (last) begins(session, last)
    session.emit("response.spoken.end", { reason: "turn_eos" })
    await vi.advanceTimersByTimeAsync(1_000)
  }
  question(sessions.at(-1)!, "q4", { words: "那换吧", task: "那换吧" })
  expect(solve.mock.lastCall![0].words).toBe("那换吧")
  expect(solve.mock.lastCall![0].offered).toBeUndefined()
  talk.close()
})

it("does not repeat in a new session how far a task is", async () => {
  const { solve } = thinking()
  const { first, talk } = await call({ solve, bots, states: true, open: [{ id: "t0", text: "改标题", bot: "lin", seconds: 40, stage: "waiting" }] })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(events(first)).toEqual([])
  talk.receive({ type: "progress", tasks: [{ id: "t0", stage: "begun" }], away: [] })
  await vi.advanceTimersByTimeAsync(2_000)
  expect(events(first).map(({ content }) => content)).toEqual([expect.stringContaining("has begun with \"改标题\" now")])
  talk.close()
})

it("hands over to a page that is still from before in the way it knows, and only to its own bot", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve, bots, passes: false })
  question(first, "q1", { words: "让小林查一下这个节目", task: "查画面里节目的名字" })
  expect(messages().slice(1)).toEqual([{ type: "answered", text: "查画面里节目的名字", quick: "" }])
  talk.receive({ type: "reply", text: "叫《秧BOT》" })
  expect(events(first).at(-1)!.content).toContain("秧BOT")
  question(first, "q2", { words: "那它几点结束", task: "节目几点结束" })
  expect(solve.mock.lastCall![0]).toMatchObject({ bots: [bots[0]], open: [] })
  await answer({ act: "silent" })
  talk.close()
})

it("tells results that come together one after the other, the caller's own question first", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve, bots })
  question(first, "q1", { words: "那它好看吗", task: "节目好看吗" })
  for (const [id, text] of [["r1", "叫《秧BOT》"], ["r2", "明天有雨"]] as const) talk.receive({ type: "reply", id, text })
  await answer("挺好看的。")
  const given = () => events(first).filter(({ content }) => /秧BOT|有雨|好看/.test(content)).map(({ content }) => /秧BOT|有雨|好看/.exec(content)![0])
  expect(given()).toEqual(["秧BOT"])
  const next = async () => {
    begins(first)
    first.emit("response.spoken.end", { reason: "turn_eos" })
    await vi.advanceTimersByTimeAsync(1_000)
  }
  await next()
  expect(given()).toEqual(["秧BOT", "好看"])
  expect(told()).toEqual(["r1"])
  await next()
  expect(given()).toEqual(["秧BOT", "好看", "有雨"])
  await next()
  expect(told()).toEqual(["r1", "r2"])
  talk.close()
})

it("does not let the quick mind turn a plain order into something else while others are being worked on", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve, bots, open: [{ id: "t0", text: "改标题", bot: "main", seconds: 1 }] })
  // The bot that is called by name has nothing to do yet, so this cannot be the same again.
  question(first, "q1", { words: "让小林查一下这个节目", task: "查画面里节目的名字" })
  expect(solve).not.toHaveBeenCalled()
  expect(passed().map(({ bot }) => bot!.id)).toEqual(["lin"])
  question(first, "q2", { words: "标题先放着，帮我查一下天气", task: "查天气" })
  await answer({ act: "drop", tasks: ["t0"] })
  expect(messages()).toContainEqual({ type: "dropped", tasks: ["t0"] })
  question(first, "q3", { words: "帮我查一下票价", task: "查票价" })
  await answer({ act: "pass", bot: bots.find(({ id }) => id === "lin")! })
  expect(passed().map(({ bot }) => bot!.id)).toEqual(["lin", "main", "main"])
  question(first, "q4", { words: "帮我查一下快递到哪了", task: "查快递" })
  await answer({ act: "same" })
  question(first, "q5", { words: "再查一下票价", task: "查票价" })
  await answer({ act: "same" })
  expect(passed().map(({ text }) => text)).toEqual(["查画面里节目的名字", "查天气", "查票价", "查快递"])
  talk.close()
})

it("keeps a promise that the model made without passing anything on", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve, bots })
  const promise = (text: string) => {
    first.emit("response.unit.started")
    first.emit("response.spoken.delta", { steps: [{ kind: "text", text }], audio: "AAAAPw==" })
    first.emit("response.spoken.end", { reason: "turn_eos" })
  }
  const reminders = () => events(first).filter(({ content }) => content.includes("called no tool"))
  promise("好的，我这就帮你搜附近的修车店。")
  await vi.advanceTimersByTimeAsync(3_000)
  expect(reminders()).toHaveLength(1)
  // It does so now.
  question(first, "q1", { words: "帮我搜搜附近的修车店", task: "搜附近的修车店" })
  await vi.advanceTimersByTimeAsync(9_000)
  expect(passed().map(({ text }) => text)).toEqual(["搜附近的修车店"])

  // This is only what it was told to say about it.
  promise("我这就让 Fern 去查。")
  // It does not, so the promise itself goes out.
  promise("稍等，我去查一下票价。")
  await vi.advanceTimersByTimeAsync(9_000)
  // The first is still being worked on, so this could have been the same again.
  await answer({ act: "same" })
  expect(passed().map(({ text, bot }) => [text, bot!.id])).toEqual([["搜附近的修车店", "main"], ["稍等，我去查一下票价。", "main"]])
  expect(reminders()).toHaveLength(2)
  promise("我这就让 Fern 去查。")
  // Nobody could do anything with this one. It comes long after it was told to say that Fern is still on it.
  await vi.advanceTimersByTimeAsync(12_000)
  promise("稍等，我这就去查。")
  await vi.advanceTimersByTimeAsync(9_000)
  expect(passed()).toHaveLength(2)
  expect(events(first).filter(({ content }) => content.includes("麻烦再说一遍"))).toHaveLength(1)
  promise("好的，我去查一下。")
  talk.receive({ type: "interrupt" })
  promise("好的，那就不查了。")
  await vi.advanceTimersByTimeAsync(9_000)
  expect(passed()).toHaveLength(2)
  talk.close()
})

it("gives the model a sharp picture once, and the quick mind only when the words are about the view", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve })
  // Nothing is shown yet.
  talk.receive({ type: "frame", picture: "SHARP", sharp: true })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(first.inputs().at(-1)).not.toHaveProperty("video_frames")
  talk.receive({ type: "frame", picture: "small" })
  await vi.advanceTimersByTimeAsync(300)
  talk.receive({ type: "frame", picture: "SHARP", sharp: true })
  const video = sessions[1]!
  video.emit("session.created")
  await vi.advanceTimersByTimeAsync(2_000)
  expect(video.inputs()).toMatchObject([{ video_frames: ["SHARP"], max_slice_nums: 4 }, { video_frames: ["small"] }])
  expect(video.inputs()[1]).not.toHaveProperty("max_slice_nums")
  const seen = async (words: string) => {
    talk.receive({ type: "say", text: words })
    await answer({ act: "silent" })
    return (solve.mock.lastCall![0] as { pictures: string[] }).pictures
  }
  expect(await seen("上面写的几点")).toEqual(["SHARP"])
  expect(await seen("一年有几周")).toEqual(["small"])
  talk.receive({ type: "frame", picture: "moved" })
  expect(await seen("上面写的几点")).toEqual(["moved"])
  await vi.advanceTimersByTimeAsync(1_000)
  expect(video.inputs().at(-1)).toMatchObject({ video_frames: ["moved"] })
  talk.close()
})

it("says that it is looking something up, and then the answer", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve, searches: true, bots })
  question(first, "q1", { words: "帮我查一下明天的天气" })
  expect(passed()).toEqual([])
  solve.mock.lastCall![2]()
  expect(first.sent.at(-1)).toMatchObject({ type: "input.tool_result", tool_call_id: "q1", content: expect.stringContaining("looked up") })
  await answer("明天有雨。")
  expect(events(first).at(-1)).toMatchObject({ type: "input.standalone_event", content: expect.stringContaining("明天有雨。") })
  // Nobody wants to hear it any more.
  question(first, "q2", { words: "那后天的呢" })
  talk.receive({ type: "interrupt" })
  const before = events(first).length
  solve.mock.lastCall![2]()
  expect(events(first)).toHaveLength(before)
  talk.close()
})

it("keeps watching for something in the next session, and knows what it has said about it", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve })
  question(first, "q1", { words: "看到红色的杯子就告诉我" })
  await answer({ act: "watch", what: "红色的杯子出现" })
  expect(first.sent.at(-1)).toMatchObject({ type: "input.tool_result", tool_call_id: "q1", content: expect.stringMatching(/红色的杯子出现[^]*turn on the camera/) })
  expect(messages().slice(-2)).toMatchObject([{ type: "watching", what: "红色的杯子出现" }, { type: "settled", quick: "" }])
  expect(talk.isWatching!()).toBe(true)
  const own = (session: Session, text: string) => {
    session.emit("response.unit.started")
    session.emit("response.spoken.delta", { steps: [{ kind: "text", text }], audio: "AAAAPw==" })
    session.emit("response.spoken.end", { reason: "turn_eos" })
  }
  own(first, "好，我帮你看着桌子。")
  talk.receive({ type: "frame", picture: "A" })
  await vi.advanceTimersByTimeAsync(300)
  expect(promptOf(sessions[1]!)).toContain("红色的杯子出现")
  expect(promptOf(sessions[1]!)).not.toContain("Since then")
  sessions[1]!.emit("session.created")
  await vi.advanceTimersByTimeAsync(6_000)
  expect(talk.isWatching!()).toBe(true)
  own(sessions[1]!, "红杯子来了。")
  // Told. Silence may end the call again.
  expect(talk.isWatching!()).toBe(false)
  talk.receive({ type: "blind" })
  await vi.advanceTimersByTimeAsync(300)
  expect(promptOf(sessions[2]!)).toContain("Since then you have said \"红杯子来了。\"")
  sessions[2]!.emit("session.created")
  question(sessions[2]!, "q2", { words: "不用盯了" })
  expect(solve.mock.lastCall![0]).toMatchObject({ watching: "红色的杯子出现" })
  await answer({ act: "watch", what: "" })
  expect(sessions[2]!.sent.at(-1)).toMatchObject({ content: expect.stringContaining("no longer watch") })
  own(sessions[2]!, "好，不盯了。")
  talk.receive({ type: "frame", picture: "A" })
  await vi.advanceTimersByTimeAsync(300)
  expect(promptOf(sessions[3]!)).not.toContain("红色的杯子出现\".")
  sessions[3]!.emit("session.created")
  // Mostly it agrees without passing it on.
  own(sessions[3]!, "好的，水开了我就告诉你，我先听着，一有声音就叫你。")
  talk.receive({ type: "blind" })
  await vi.advanceTimersByTimeAsync(300)
  expect(promptOf(sessions[4]!)).toContain("watching and listening for this: \"好的，水开了")
  sessions[4]!.emit("session.created")
  // What it promises about the work of a bot is something else, and nobody has to be reminded of a watch.
  own(sessions[4]!, "已经交给 Fern 了，一有结果就告诉你。")
  await vi.advanceTimersByTimeAsync(9_000)
  expect(events(sessions[4]!)).toEqual([])
  expect(messages().filter(({ type }) => type === "watching").at(-1)).toMatchObject({ what: expect.stringContaining("水开了") })
  own(sessions[4]!, "好的，不盯了。")
  expect(messages().filter(({ type }) => type === "watching").at(-1)).toEqual({ type: "watching", what: null })
  expect(talk.isWatching!()).toBe(false)
  talk.close()
  sessions.length = 0
  const next = await call({ solve, watch: "水开了" })
  expect(promptOf(next.first)).toContain("watching and listening for this: \"水开了\"")
  next.talk.close()
})

it("moves to a new session before the service ends the old one, in a quiet moment", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve })
  const voice = new Uint8Array(new Int16Array(1_920).fill(3_000).buffer)
  await vi.advanceTimersByTimeAsync(8 * 60_000 - 2_000)
  question(first, "q1", { words: "一年有几周" })
  await vi.advanceTimersByTimeAsync(5_000)
  // Somebody waits for an answer.
  expect(sessions).toHaveLength(1)
  await answer("五十二周。")
  arrives(first, events(first)[0]!)
  first.emit("response.spoken.delta", { steps: [{ kind: "text", text: "五十二周。" }], audio: "AAAAPw==" })
  first.emit("response.spoken.end", { reason: "turn_eos" })
  talk.hear(voice)
  await vi.advanceTimersByTimeAsync(3_000)
  expect(sessions).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(3_000)
  expect(sessions).toHaveLength(2)
  expect(promptOf(sessions[1]!)).toContain("五十二周。")
  sessions[1]!.emit("session.created")
  await vi.advanceTimersByTimeAsync(2_000)
  expect(sessions[1]!.inputs().length).toBeGreaterThan(0)
  expect(options.onLost).not.toHaveBeenCalled()
  expect(messages().map(({ type }) => type)).not.toContain("clear")
  // At the latest after nine and a half minutes, whatever goes on.
  for (let at = 0; at < 9.6 * 60; at++) {
    talk.hear(voice)
    await vi.advanceTimersByTimeAsync(1_000)
  }
  expect(sessions).toHaveLength(3)
  // A result is told to its end.
  sessions[2]!.emit("session.created")
  for (let at = 0; at < 9.5 * 60 - 3; at++) {
    talk.hear(voice)
    await vi.advanceTimersByTimeAsync(1_000)
  }
  talk.receive({ type: "reply", id: "r1", text: "一共三场。" })
  arrives(sessions[2]!, events(sessions[2]!).at(-1)!)
  sessions[2]!.emit("response.spoken.delta", { steps: [{ kind: "text", text: "一共" }], audio: "AAAAPw==" })
  for (let at = 0; at < 10; at++) {
    talk.hear(voice)
    await vi.advanceTimersByTimeAsync(1_000)
  }
  expect(sessions).toHaveLength(3)
  sessions[2]!.emit("response.spoken.end", { reason: "turn_eos" })
  await vi.advanceTimersByTimeAsync(2_000)
  expect(sessions).toHaveLength(4)
  talk.close()
})

it("wakes no bot for what the model has read from the picture itself", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve, bots })
  talk.receive({ type: "frame", picture: "A" })
  await vi.advanceTimersByTimeAsync(300)
  const video = sessions[1]!
  video.emit("session.created")
  expect(first.close).toHaveBeenCalledOnce()
  const own = async (id: string, words: string, text: string, solution: CallSolution) => {
    options.send.mockClear()
    video.emit("response.unit.started")
    video.emit("response.spoken.delta", { audio: "AAAAPw==" })
    question(video, id, { words })
    await answer(solution)
    const early = messages().map(({ type }) => type)
    video.emit("response.spoken.delta", { steps: [{ kind: "text", text }] })
    video.emit("response.spoken.end", { reason: "turn_eos" })
    await vi.advanceTimersByTimeAsync(0)
    return { early, last: messages().filter(({ type }) => type === "settled" || type === "passed"), spoke: messages().filter(({ type }) => type === "spoke").map(({ text: said }) => said) }
  }
  const pass: CallSolution = { act: "pass" }
  const read = await own("q1", "这张通知写的几点", "上面写着八点四十。", pass)
  expect(read.early).toEqual(["asked"])
  expect(read.last).toEqual([{ type: "settled", text: "这张通知写的几点", quick: "" }])
  expect(read.spoke).toEqual(["上面写着八点四十。"])
  expect(video.sent.at(-1)).toMatchObject({ type: "input.tool_result", tool_call_id: "q1", content: expect.stringContaining("Say nothing") })
  // It could not, or only promised, or it was not about the picture.
  for (const [id, words, text] of [["q2", "这张通知写的几点", "有点看不清，请拿近一点。"], ["q3", "看看这是哪里", "好的，我这就帮你查。"], ["q4", "我的包裹到了没", "这个我也想知道呢。"]] as const) {
    expect((await own(id, words, text, pass)).last).toMatchObject([{ type: "passed", text: words }])
  }
  // The quick mind may know better.
  await own("q5", "这张通知写的几点", "上面写着八点半。", { act: "answer", text: "八点四十。" })
  expect(events(video).at(-1)!.content).toMatch(/correct what was wrong[^]*八点四十/)
  talk.close()
})

it("reads a picture itself that the quick mind may not see", async () => {
  const { solve, answer } = thinking()
  const { talk } = await call({ solve, bots })
  talk.receive({ type: "frame", picture: "A" })
  await vi.advanceTimersByTimeAsync(300)
  const video = sessions[1]!
  video.emit("session.created")
  const unseen: CallSolution = { act: "pass", unseen: true }
  const last = () => messages().filter(({ type }) => type === "settled" || type === "passed")
  const say = (text: string) => {
    video.emit("response.unit.started")
    video.emit("response.spoken.delta", { steps: [{ kind: "text", text }] })
    video.emit("response.spoken.end", { reason: "turn_eos" })
  }
  question(video, "q1", { words: "这张通知写的几点" })
  await answer(unseen)
  expect(video.sent.at(-1)).toMatchObject({ type: "input.tool_result", tool_call_id: "q1", content: expect.stringContaining("Nobody but you can see this") })
  // It listens for a second before it begins.
  video.emit("response.unit.started")
  video.emit("response.spoken.end", { reason: "listen" })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(last()).toEqual([])
  say("上面写着八点四十。")
  await vi.advanceTimersByTimeAsync(0)
  expect(last()).toEqual([{ type: "settled", text: "这张通知写的几点", quick: "" }])
  // It says nothing, or cannot read it either.
  options.send.mockClear()
  question(video, "q2", { words: "这上面的电话是多少" })
  await answer(unseen)
  await vi.advanceTimersByTimeAsync(4_100)
  expect(last()).toMatchObject([{ type: "passed", text: "这上面的电话是多少" }])
  say("Fern 在看了。")
  options.send.mockClear()
  question(video, "q3", { words: "这张单子多少钱" })
  await answer(unseen)
  say("有点看不清，请拿近一点。")
  await vi.advanceTimersByTimeAsync(0)
  expect(last()).toMatchObject([{ type: "passed", text: "这张单子多少钱" }])
  say("Fern 在看了。")
  // What has nothing to do with the picture is asked again without it.
  options.send.mockClear()
  question(video, "q4", { words: "法国的首都是哪里" })
  await answer(unseen)
  expect(solve.mock.lastCall![0]).toMatchObject({ words: "法国的首都是哪里", pictures: [] })
  await answer({ act: "answer", text: "巴黎。" })
  expect(last()).toEqual([{ type: "settled", text: "法国的首都是哪里", quick: "巴黎。" }])
  arrives(video, events(video).at(-1)!)
  say("巴黎。")
  const asked = () => video.sent.filter((message) => JSON.stringify(message).includes("Nobody but you can see this")).length
  // It was through with it before the quick mind gave up.
  options.send.mockClear()
  const before = asked()
  question(video, "q5", { words: "这上面写的几点" })
  await vi.advanceTimersByTimeAsync(100)
  say("上面写着九点半。")
  await answer(unseen)
  expect(last()).toEqual([{ type: "settled", text: "这上面写的几点", quick: "" }])
  expect(asked()).toBe(before)
  // Two at once: its answer belongs to the first, and a bot takes the second.
  options.send.mockClear()
  question(video, "q6", { words: "这个牌子上写的什么" })
  question(video, "q7", { words: "那张单子多少钱" })
  await answer(unseen)
  await answer(unseen)
  expect(last()).toMatchObject([{ type: "passed", text: "那张单子多少钱" }])
  say("Fern 在看了。")
  talk.receive({ type: "interrupt" })
  await vi.advanceTimersByTimeAsync(13_000)
  // Nor does it begin again after it was told to stop.
  options.send.mockClear()
  const stopped = asked()
  question(video, "q8", { words: "这张票是几点的" })
  talk.receive({ type: "interrupt" })
  await answer(unseen)
  expect(asked()).toBe(stopped)
  expect(last()).toMatchObject([{ type: "passed", text: "这张票是几点的" }])
  talk.close()
})

it("holds the sound back while the way to the service is stuck, and gives up on a dead one", async () => {
  const { first, talk } = await call()
  const confirm = () => { for (const { input_id } of first.inputs() as { input_id: string }[]) first.emit("response.unit.started", { input_id }) }
  for (let i = 0; i < 5; i++) {
    await vi.advanceTimersByTimeAsync(1_000)
    confirm()
  }
  const before = first.inputs().length
  expect(before).toBeGreaterThanOrEqual(5)
  await vi.advanceTimersByTimeAsync(6_000)
  expect(first.inputs()).toHaveLength(before + 2)
  confirm()
  await vi.advanceTimersByTimeAsync(600)
  expect(first.inputs()).toHaveLength(before + 3)
  confirm()
  await vi.advanceTimersByTimeAsync(8_000)
  expect(options.onLost).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(2_500)
  expect(options.onLost).toHaveBeenCalledOnce()
  talk.close()
})

it.each([
  [undefined, "https://api.modelbest.cn/v1/realtime?model=MiniCPM-o-5.5&mode=audio"],
  ["wss://api.modelbest.ai/v1/realtime", "https://api.modelbest.ai/v1/realtime?model=MiniCPM-o-5.5&mode=audio"],
])("connects to the address that is set up (%s)", async (url, address) => {
  const opening = openTalk({ CALL_LIVE_MODELBEST_API_KEY: "key", CALL_LIVE_MODELBEST_URL: url }, "Case", options)
  await vi.advanceTimersByTimeAsync(0)
  expect(sessions[0]!.address).toBe(address)
  sessions[0]!.emit("session.created")
  const { talk } = await opening
  talk.close()
})

it("drops duplicate ask_chat calls during or right after solve and suppresses owed while solving", async () => {
  let resolveSolve: ((solution: CallSolution) => void) | undefined
  const solve = vi.fn((_q, _signal, onSearch) => new Promise<CallSolution>((resolve) => {
    onSearch()
    resolveSolve = resolve
  }))
  const { first, talk } = await call({ solve, searches: true })
  const ask = (id: string, words: string) => first.emit("response.tool_call.done", {
    tool_call_id: id, call: { name: "ask_chat", arguments: { words } },
  })
  const voice = new Uint8Array(new Int16Array(1_920).fill(4_096).buffer)
  talk.hear(voice)
  ask("q1", "查一下这家公司")
  first.emit("response.spoken.end", { reason: "turn_eos", full_text: "好，我这就去查一下这家公司。" })
  ask("q2", "查一下这家公司")
  await vi.advanceTimersByTimeAsync(7_000)
  expect(solve).toHaveBeenCalledTimes(1)
  expect(options.send.mock.calls.filter(([m]) => m.type === "passed")).toHaveLength(0)

  resolveSolve!({ act: "answer", text: "这家公司在深圳福田区。" })
  await vi.advanceTimersByTimeAsync(0)
  expect(options.send).toHaveBeenCalledWith({ type: "settled", text: "查一下这家公司", quick: "这家公司在深圳福田区。" })

  ask("q3", "查一下这家公司")
  await vi.advanceTimersByTimeAsync(0)
  expect(solve).toHaveBeenCalledTimes(1)

  solve.mockResolvedValueOnce({ act: "answer", text: "今天晴转多云。" })
  await vi.advanceTimersByTimeAsync(100)
  talk.hear(voice)
  ask("q4", "查一下上海天气")
  await vi.advanceTimersByTimeAsync(0)
  expect(solve).toHaveBeenCalledTimes(2)
  talk.close()
})

it("ignores ask_chat calls that echo an injected bot reply", async () => {
  const solve = vi.fn(async (): Promise<CallSolution> => ({ act: "pass" }))
  const { first, talk } = await call({ solve })
  const replyText = "这是比亚迪唐，属于比亚迪王朝系列，如果想查具体款式可以看下中控。"
  talk.receive({ type: "reply", id: "r1", text: replyText })
  first.emit("response.unit.started", {
    standalone_events: [{ event_id: first.sent.find(({ type }) => type === "input.standalone_event")!.event_id }],
  })
  options.send.mockClear()
  first.emit("response.tool_call.done", {
    tool_call_id: "echo_1",
    call: { name: "ask_chat", arguments: { words: replyText, task: replyText } },
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(solve).not.toHaveBeenCalled()
  expect(options.send).not.toHaveBeenCalled()
  expect(first.sent.at(-1)).toMatchObject({ type: "input.tool_result", tool_call_id: "echo_1" })
  talk.close()
})
