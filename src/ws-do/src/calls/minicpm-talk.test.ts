import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { openMiniCPMTalk } from "./minicpm-talk"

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
  const start = openMiniCPMTalk("key", "Case", { ...options, ...extra })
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
  expect(options.send.mock.calls).toEqual([[{ type: "asked", text: "记录需求" }], [{ type: "answered", text: "记录需求", quick: "" }]])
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
  expect(options.send.mock.calls).toEqual([[{ type: "quick", text: "开始" }], [{ type: "clear" }], [{ type: "quick", text: "下一句" }]])
  expect(options.sendSound).not.toHaveBeenCalled()
  talk.close()
})

it("cancels initialization on hangup and discards late input", async () => {
  const stop = new AbortController()
  const start = openMiniCPMTalk("key", "Case", options, stop.signal)
  await vi.advanceTimersByTimeAsync(0)
  stop.abort()
  await expect(start).rejects.toThrow("did not start")
  sessions[0]!.emit("session.created")
  expect(sessions[0]!.close).toHaveBeenCalledOnce()
  expect(options.onLost).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it("fails once if initialization times out or a running service closes", async () => {
  const start = expect(openMiniCPMTalk("key", "Case", options)).rejects.toThrow("did not start")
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
  expect(options.send.mock.calls.map(([m]) => m).filter((m) => m.type === "answered").map((m) => m.text)).toEqual(["任务一", "任务二"])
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
    first.emit("response.unit.started", { standalone_events: [{ event_id: events(first).at(-1)!.event_id }] })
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
  expect(options.send.mock.calls).toEqual([[{ type: "asked", text: task }], [{ type: "answered", text: task, quick: "" }]])
  expect(first.sent.at(-1)).toMatchObject({ type: "input.tool_result", tool_call_id: "v1", content: expect.stringMatching(/wait|等待/i) })
  talk.receive({ type: "reply", text: "已核实，测试版为 1.2.3。" })
  expect(first.sent.at(-1)).toMatchObject({ type: "input.standalone_event", content: expect.stringContaining("1.2.3") })
  talk.close()
})

function thinking() {
  const answers: ((answer: string | null) => void)[] = []
  const solve = vi.fn((_question: object, _signal: AbortSignal) => new Promise<string | null>((resolve) => { answers.push(resolve) }))
  const answer = async (text: string | null) => { answers.shift()!(text); await vi.advanceTimersByTimeAsync(0) }
  return { solve, answer }
}
const question = (session: Session, id: string, args: object) => session.emit("response.tool_call.done", { tool_call_id: id, call: { name: "ask_chat", arguments: args } })
const messages = () => options.send.mock.calls.map(([message]) => message as { type: string; text?: string })
const events = (session: Session) => session.sent.filter(({ type }) => type === "input.standalone_event") as { event_id: string; content: string }[]

it("lets the quick mind answer in the caller's words, keeps its text on screen and does not wake the bot", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve, history: [{ role: "user", text: "说说水" }] })
  question(first, "q1", { words: "它几度开", task: "水几度沸腾" })
  expect(solve).toHaveBeenCalledWith({ words: "它几度开", task: "水几度沸腾", history: [{ role: "user", text: "说说水" }], pictures: [] }, expect.any(AbortSignal))
  expect(first.sent.at(-1)).toMatchObject({ type: "input.tool_result", tool_call_id: "q1" })
  await answer("水在100度沸腾。")
  expect(messages()).toEqual([{ type: "asked", text: "它几度开" }, { type: "settled", text: "它几度开", quick: "水在100度沸腾。" }])
  const [event] = events(first)
  expect(event!.content).toContain("水在100度沸腾。")
  first.emit("response.unit.started", { standalone_events: [{ event_id: event!.event_id }] })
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
  for (const _ of [1, 2]) question(first, "q1", { words: "把它改了", task: "把标题改成蓝色" })
  expect(solve).toHaveBeenCalledOnce()
  expect(messages().some(({ type }) => type === "answered")).toBe(false)
  await answer(null)
  solve.mockRejectedValueOnce(new Error("offline"))
  question(first, "q2", { task: "查日志" })
  await vi.advanceTimersByTimeAsync(0)
  expect(messages().filter(({ type }) => type === "answered").map(({ text }) => text)).toEqual(["把标题改成蓝色", "查日志"])
  expect(messages().some(({ type }) => type === "settled")).toBe(false)
  talk.close()
})

it("does not speak an answer after an interrupt, but shows it and still hands work over", async () => {
  const { solve, answer } = thinking()
  const { first, talk } = await call({ solve })
  question(first, "q1", { words: "为什么", task: "为什么" })
  question(first, "q2", { words: "记下来", task: "记下来" })
  talk.receive({ type: "interrupt" })
  await answer("因为。")
  await answer(null)
  expect(events(first)).toHaveLength(1)
  expect(messages().map(({ type }) => type)).toEqual(["asked", "asked", "clear", "settled", "answered"])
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
