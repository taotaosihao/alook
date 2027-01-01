/// <reference types="@cloudflare/vitest-plugin/types" />
import { runInDurableObject } from "cloudflare:test"
import { env, exports } from "cloudflare:workers"
import { CallClientMessageSchema, unpackCallSound, type CallClientMessage, type CallServerMessage } from "@alook/shared/call-live"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

const runtimeEnv = env as unknown as Env
const worker = (exports as unknown as { default: { fetch(request: Request): Promise<Response> } }).default
const realFetch = globalThis.fetch
const names = ["CALL_QUICK_BASE_URL", "CALL_QUICK_API_KEY", "CALL_QUICK_MODEL", "CALL_EARS_API_KEY", "CALL_VOICE_API_KEY", "CALL_VOICE_ID", "CALL_LIVE_API_KEY", "CALL_LIVE_MODELBEST_API_KEY"] as const

type Service = { url: URL; headers: Headers; socket: WebSocket; got: Record<string, unknown>[]; soundBytes: number }
let services: Service[] = []
let modelAnswers: string[] = []
let refuse: string[] = []

function call(id: string) {
  return worker.fetch(new Request(`https://ws.test/api/ws/call?id=${id}`, { headers: { Upgrade: "websocket" } }))
}

function prepare(id: string, phone?: object) {
  return runtimeEnv.CALL_DO.get(runtimeEnv.CALL_DO.idFromName(id)).fetch("http://internal/prepare", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ botName: "Coder", phone }),
  })
}

async function openCall(history: Extract<CallClientMessage, { type: "start" }>["history"] = [], phone?: object) {
  const id = crypto.randomUUID()
  expect((await prepare(id, phone)).status).toBe(200)
  const response = await call(id)
  expect(response.status).toBe(101)
  const socket = response.webSocket!
  const got: CallServerMessage[] = []
  const sounds: { id: number; bytes: number }[] = []
  socket.binaryType = "arraybuffer"
  socket.accept()
  socket.addEventListener("message", ({ data }) => {
    if (typeof data === "string") got.push(JSON.parse(data) as CallServerMessage)
    else {
      const { id: piece, sound } = unpackCallSound(data as ArrayBuffer)
      sounds.push({ id: piece, bytes: sound.byteLength })
    }
  })
  const send = (message: CallClientMessage) => { socket.send(JSON.stringify(message)) }
  send({ type: "start", language: "zh-CN", history, passes: true })
  return { id, socket, got, sounds, send }
}

/** A provider's connection belongs to the call's object, so it is used from there. */
const within = (id: string, act: () => void) => runInDurableObject(runtimeEnv.CALL_DO.get(runtimeEnv.CALL_DO.idFromName(id)), act)

const service = (host: string) => vi.waitFor(() => {
  const found = services.find(({ url }) => url.host.includes(host))
  if (!found) throw new Error(`${host} was not reached`)
  return found
})
const sees = (got: unknown[], wanted: Record<string, unknown>) => vi.waitFor(() => { expect(got).toContainEqual(expect.objectContaining(wanted)) })

beforeEach(() => {
  services = []
  modelAnswers = []
  refuse = []
  Object.assign(runtimeEnv, { CALL_QUICK_BASE_URL: "https://model.test/v1", CALL_QUICK_API_KEY: "key", CALL_QUICK_MODEL: "fast", CALL_EARS_API_KEY: "ears", CALL_VOICE_API_KEY: "voice", CALL_VOICE_ID: "v1" })
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.host === "model.test") {
      // Rejects options that this runtime does not support, which a stub would hide.
      void new Request(url, { ...init, signal: null })
      const content = modelAnswers.shift()
      if (content === undefined) return Promise.resolve(new Response(null, { status: 500 }))
      return Promise.resolve(new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`))
    }
    if (!/deepgram|cartesia|openai|modelbest/.test(url.host)) return realFetch(input, init)
    if (refuse.some((host) => url.host.includes(host))) return Promise.resolve(new Response("no", { status: 401 }))
    const { 0: client, 1: server } = new WebSocketPair()
    server.binaryType = "arraybuffer"
    server.accept()
    const found: Service = { url, headers: new Headers(init?.headers), socket: server, got: [], soundBytes: 0 }
    services.push(found)
    server.addEventListener("message", ({ data }) => {
      if (typeof data !== "string") {
        found.soundBytes += (data as ArrayBuffer).byteLength
        return
      }
      const message = JSON.parse(data) as Record<string, unknown>
      found.got.push(message)
      if (message.type === "session.init") server.send(JSON.stringify({ type: "session.created", session_id: "s" }))
      if (message.type === "session.start") server.send(JSON.stringify({ type: "session.started", session: { id: "s" } }))
      if (typeof message.transcript === "string") {
        server.send(JSON.stringify({ type: "chunk", data: btoa("\u0001\u0002".repeat(2_400)), context_id: message.context_id, done: false }))
        server.send(JSON.stringify({ type: "done", context_id: message.context_id, done: true }))
      }
    })
    return Promise.resolve(new Response(null, { status: 101, webSocket: client }))
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  for (const name of names) delete runtimeEnv[name]
})

const turn = (event: string, transcript: string) => JSON.stringify({ type: "TurnInfo", event, transcript, turn_index: 0 })

it("hears, answers at once in its own voice, and fits the bot's correction in", async () => {
  const { id, socket, got, sounds, send } = await openCall()
  await sees(got, { type: "ready", duplex: true })
  const ears = await service("deepgram")
  expect(ears.headers.get("Authorization")).toBe("Token ears")
  expect(ears.url.searchParams.getAll("language_hint")).toEqual(["zh-CN", "en"])
  socket.send(new Uint8Array(3_840))
  await vi.waitFor(() => { expect(ears.soundBytes).toBe(3_840) })

  modelAnswers.push("会议在周三。", "CORRECT")
  await within(id, () => { ears.socket.send(turn("Update", "会议")) })
  await sees(got, { type: "hearing", text: "会议" })
  await within(id, () => { ears.socket.send(turn("EagerEndOfTurn", "会议哪天")) })
  await within(id, () => { ears.socket.send(turn("EndOfTurn", "会议哪天")) })
  await sees(got, { type: "answered", text: "会议哪天", quick: "会议在周三。" })
  await sees(got, { type: "said", id: 1 })
  expect(sounds).toEqual([{ id: 1, bytes: 4_800 }])
  const mouth = await service("cartesia")
  expect(mouth.headers.get("X-API-Key")).toBe("voice")
  expect(mouth.got[0]).toMatchObject({ transcript: "会议在周三。", language: "zh", voice: "v1", continue: false })

  send({ type: "spoken", id: 1 })
  send({ type: "reply", text: "是周四。" })
  await sees(got, { type: "say", text: "刚才说得不对，是周四。", device: false })
  socket.close(1000)
  await vi.waitFor(() => { expect(ears.got).toContainEqual({ type: "CloseStream" }) })
})

it("lets the phone read when the voice service refuses", async () => {
  refuse = ["cartesia"]
  const { got, send, socket } = await openCall()
  await sees(got, { type: "ready" })
  modelAnswers.push("你好！")
  send({ type: "say", text: "你好" })
  await sees(got, { type: "say", text: "你好！", device: true })
  socket.close(1000)
})

it("opens each prepared call once, and none that was not prepared", async () => {
  const { id, socket } = await openCall()
  expect((await call(id)).status).toBe(404)
  expect((await call(crypto.randomUUID())).status).toBe(404)
  expect((await call("not-an-id")).status).toBe(400)
  socket.close(1000)
  delete runtimeEnv.CALL_EARS_API_KEY
  expect((await prepare(crypto.randomUUID())).status).toBe(501)
})

it("says that the call is over when hearing breaks off", async () => {
  const { id, got } = await openCall()
  await sees(got, { type: "ready" })
  const ears = await service("deepgram")
  await within(id, () => { ears.socket.close(1011) })
  await sees(got, { type: "over", reason: "lost" })
})

it("holds the call with a live model, which hands work to the bot", async () => {
  runtimeEnv.CALL_LIVE_API_KEY = "live"
  const { id, got, send, socket, sounds } = await openCall()
  await sees(got, { type: "ready", duplex: true })
  const live = await service("openai")
  expect(live.got[0]).toMatchObject({ type: "session.start", session: { model: "gpt-live-1.2", delegation: { type: "client" } } })
  expect(services).toHaveLength(1)
  socket.send(new Uint8Array(480).fill(9))
  await sees(live.got, { type: "session.input_audio.append" })

  const say = (message: unknown) => within(id, () => { live.socket.send(JSON.stringify(message)) })
  send({ type: "frame", picture: "/9j/AAAA" })
  modelAnswers.push("像是电容。", "ADD", "SKIP")
  await say({ type: "session.input_transcript.delta", delta: "这是" })
  await say({ type: "session.delegation.created", delegation: { id: "d1", target: "client" } })
  await say({ type: "session.input_transcript.delta", delta: "什么" })
  await say({ type: "session.output_transcript.delta", delta: "我看看。" })
  await say({ type: "session.output_audio.delta", delta: btoa("\u0001\u0010".repeat(240)) })
  await sees(got, { type: "answered", text: "这是什么", quick: "我看看。 像是电容。" })
  await sees(live.got, { type: "session.commentary.append", delegation_id: "d1", content: "像是电容。" })
  expect(sounds).toEqual([{ id: 0, bytes: 480 }])

  send({ type: "reply", text: "是 10 微法的电容。" })
  await sees(live.got, { type: "session.commentary.append", content: "是 10 微法的电容。" })
  send({ type: "reply", text: "没有要补充的。" })
  await sees(live.got, { type: "session.thinking.append", content: "没有要补充的。" })
  socket.close(1000)
  await sees(live.got, { type: "session.close" })
})

it("goes on in separate steps when the live model refuses", async () => {
  runtimeEnv.CALL_LIVE_API_KEY = "live"
  refuse = ["openai"]
  const { got, socket } = await openCall()
  await sees(got, { type: "ready" })
  await service("deepgram")
  socket.close(1000)
})

it("holds a private MiniCPM call and hands a single task and its result across the call socket", async () => {
  runtimeEnv.CALL_LIVE_MODELBEST_API_KEY = "modelbest-test"
  runtimeEnv.CALL_LIVE_API_KEY = "other-service"
  const history = Array.from({ length: 7 }, (_, index) => ({ role: "user" as const, text: `note-${index}` }))
  const { id, socket, send, got, sounds } = await openCall(history)
  await sees(got, { type: "ready", duplex: true })
  const live = await service("api.modelbest.cn")
  expect(services).toHaveLength(1)
  expect(live.headers.get("Authorization")).toBe("Bearer modelbest-test")
  expect(live.url.href).toBe("https://api.modelbest.cn/v1/realtime?model=MiniCPM-o-5.5&mode=audio")
  expect(live.got[0]).toMatchObject({ type: "session.init", payload: {
    fc_duplex: true, generate_audio: true,
    system: { tools: [{ type: "function", function: { name: "ask_chat" } }] },
  } })
  const init = JSON.stringify(live.got[0])
  expect(init).toContain("note-1")
  expect(init).toContain("note-6")
  expect(init).not.toContain("note-0")
  socket.send(new Uint8Array(480).fill(9))
  await vi.waitFor(() => { expect(live.got[1]?.type).toBe("input.append") }, { timeout: 2_500 })
  const input = live.got[1]!.input as Record<string, string>
  expect(input.video_frames).toBeUndefined()
  const samples = atob(input.audio_base64!)
  expect(samples).toHaveLength(64_000)
  expect(samples.slice(0, 100)).not.toBe("\0".repeat(100))
  const say = (event: object) => within(id, () => { live.socket.send(JSON.stringify(event)) })
  await say({ type: "response.think.delta", steps: [{ kind: "text", text: "private" }] })
  await say({ type: "response.spoken.delta", steps: [{ kind: "pending" }, { kind: "text", text: "我查一下。" }], audio: "AAAAPwAAAL8=", sample_rate: 24_000 })
  await sees(got, { type: "quick", text: "我查一下。" })
  await vi.waitFor(() => { expect(sounds).toEqual([{ id: 0, bytes: 4 }]) })
  const task = { type: "response.tool_call.done", tool_call_id: "t1", call: { name: "ask_chat", arguments: '{"task":"帮我查工单"}' } }
  await say(task)
  await say(task)
  await sees(got, { type: "passed", text: "帮我查工单", quick: "我查一下。" })
  await sees(live.got, { type: "input.tool_result", tool_call_id: "t1" })
  send({ type: "reply", text: "工单已完成" })
  await sees(live.got, { type: "input.standalone_event", content: expect.stringContaining("工单已完成") })
  expect(got.filter((message) => message.type === "passed")).toHaveLength(1)
  expect(JSON.stringify(got)).not.toContain("private")
  socket.close(1000)
  await sees(live.got, { type: "session.close" })
})

it("uses MiniCPM on its own and does not send audio to another provider on an authentication failure", async () => {
  delete runtimeEnv.CALL_EARS_API_KEY
  runtimeEnv.CALL_LIVE_MODELBEST_API_KEY = "bad"
  refuse = ["modelbest"]
  const { got } = await openCall()
  await sees(got, { type: "over", reason: "lost" })
  expect(services).toHaveLength(0)
})

it("answers a MiniCPM question with the quick model and wakes the bot only when it hands over", async () => {
  runtimeEnv.CALL_LIVE_MODELBEST_API_KEY = "modelbest-test"
  modelAnswers = ["SAY 水在100度沸腾。", "PASS"]
  const { id, socket, got } = await openCall()
  await sees(got, { type: "ready", duplex: true })
  const live = await service("api.modelbest.cn")
  const ask = (tool: string, task: string) => within(id, () => {
    live.socket.send(JSON.stringify({ type: "response.tool_call.done", tool_call_id: tool, call: { name: "ask_chat", arguments: { words: task, task } } }))
  })
  await ask("q1", "水几度开")
  await sees(got, { type: "settled", text: "水几度开", quick: "水在100度沸腾。" })
  await sees(live.got, { type: "input.tool_result", tool_call_id: "q1", content: expect.stringContaining("水在100度沸腾。") })
  await ask("q2", "查版本")
  await sees(got, { type: "passed", text: "查版本" })
  expect(got.filter((message) => message.type === "passed")).toHaveLength(1)
  expect(services).toHaveLength(1)
  socket.close(1000)
})

const phone = { goal: "问明天四点能不能修车", facts: "" }

/** The speech model speaks a line it was given, to its end. */
async function tells(id: string, live: Awaited<ReturnType<typeof service>>, line: string) {
  const given = await vi.waitFor(() => {
    const event = live.got.find((one) => String((one as { content?: string }).content).includes(line)) as { event_id?: string; tool_call_id?: string } | undefined
    expect(event).toBeDefined()
    return event!
  })
  await within(id, () => {
    const { event_id, tool_call_id } = given
    live.socket.send(JSON.stringify({ type: "response.unit.started", ...(event_id ? { standalone_events: [{ event_id }] } : { tool_events: [{ type: "tool_result", tool_call_id }] }) }))
    live.socket.send(JSON.stringify({ type: "response.spoken.delta", steps: [{ kind: "text", text: line }] }))
    live.socket.send(JSON.stringify({ type: "response.spoken.end", reason: "turn_eos", full_text: line }))
  })
}

it("speaks on a phone call, and gives the owner a report once they take over", async () => {
  runtimeEnv.CALL_LIVE_MODELBEST_API_KEY = "modelbest-test"
  modelAnswers = ["TALK 明天四点能修吗？", "TALK 好的。"]
  const { id, socket, send, got, sounds } = await openCall([], phone)
  await sees(got, { type: "ready", duplex: true, phone: true })
  const live = await service("api.modelbest.cn")
  await tells(id, live, "我是机主的 AI 助手")
  await sees(live.got, { type: "input.standalone_event", content: expect.stringContaining("明天四点能修吗？") })
  const cutIn = { type: "cut_in" as const, act: "waited" as const, by: "other" as const, ms: 640, level: 2_100, noise: 90, voice: 0.97 }
  expect(CallClientMessageSchema.parse(cutIn)).toEqual(cutIn)
  send(cutIn)
  // Nobody has made a sound yet.
  await within(id, () => { live.socket.send(JSON.stringify({ type: "response.tool_call.done", tool_call_id: "t0", call: { name: "heard", arguments: { words: "三点可以" } } })) })
  await sees(live.got, { type: "input.tool_result", tool_call_id: "t0", content: expect.stringContaining("Nobody said that") })
  send({ type: "voice", by: "other" })
  await within(id, () => { live.socket.send(JSON.stringify({ type: "response.tool_call.done", tool_call_id: "t1", call: { name: "heard", arguments: { words: "四点可以" } } })) })
  await sees(got, { type: "asked", text: "四点可以" })
  await sees(live.got, { type: "input.tool_result", tool_call_id: "t1", content: expect.stringContaining("好的。") })
  modelAnswers = [JSON.stringify({ confirmed: [{ question: "四点能修吗", answer: "能", quote: "四点可以" }], open: [], owner: [] })]
  send({ type: "finish" })
  await sees(live.got, { type: "session.close" })
  await sees(got, { type: "report", report: { confirmed: [{ question: "四点能修吗", answer: "能", quote: "四点可以" }], open: [], owner: [] } })
  expect(got.at(-2)).toEqual({ type: "over", reason: "finished" })
  expect(sounds).toEqual([])
  await vi.waitFor(() => { expect(socket.readyState).toBeGreaterThan(1) })
})

it("says goodbye by itself once everything is answered, and still sends the report", async () => {
  runtimeEnv.CALL_LIVE_MODELBEST_API_KEY = "modelbest-test"
  modelAnswers = ["TALK 明天四点能修吗？", "DONE 好的，谢谢，再见。"]
  const { id, send, got } = await openCall([], phone)
  const live = await service("api.modelbest.cn")
  await tells(id, live, "我是机主的 AI 助手")
  await tells(id, live, "明天四点能修吗？")
  send({ type: "voice", by: "other" })
  await within(id, () => { live.socket.send(JSON.stringify({ type: "response.tool_call.done", tool_call_id: "t1", call: { name: "heard", arguments: { words: "四点可以" } } })) })
  modelAnswers.push(JSON.stringify({ confirmed: [{ question: "四点能修吗", answer: "能", quote: "四点可以" }], open: [], owner: [] }))
  await tells(id, live, "谢谢，再见")
  // The end of the sound may still come for a moment.
  await vi.waitFor(() => { expect(got).toContainEqual({ type: "over", reason: "done" }) }, { timeout: 3_000 })
  await sees(got, { type: "report", report: { confirmed: [{ question: "四点能修吗", answer: "能", quote: "四点可以" }], open: [], owner: [] } })
  expect(got.at(-2)).toEqual({ type: "over", reason: "done" })
})

it("only listens to a call, looks on, and writes to the owner", async () => {
  runtimeEnv.CALL_LIVE_MODELBEST_API_KEY = "modelbest-test"
  modelAnswers = ["NOTE: 他手里的型号是 A12。", "A12 是上一代。"]
  const { id, socket, send, got, sounds } = await openCall([], { goal: "留意型号", facts: "", listen: true, rules: "超过 100 欧先问我" })
  await sees(got, { type: "ready", duplex: true, phone: true, listens: true })
  const live = await service("api.modelbest.cn")
  const frame = { type: "frame" as const, picture: "/9j/AAAA" }
  expect(CallClientMessageSchema.parse(frame)).toEqual(frame)
  send(frame)
  send({ type: "voice", by: "other" })
  await within(id, () => { live.socket.send(JSON.stringify({ type: "response.tool_call.done", tool_call_id: "t1", call: { name: "heard", arguments: { words: "就是这个坏了" } } })) })
  await sees(got, { type: "asked", text: "就是这个坏了" })
  await vi.waitFor(() => { expect(got).toContainEqual({ type: "note", text: "他手里的型号是 A12。" }) }, { timeout: 4_000 })
  send({ type: "say", text: "这个型号旧吗？" })
  await sees(got, { type: "note", text: "A12 是上一代。", answer: true })
  modelAnswers = [JSON.stringify({ confirmed: [{ question: "坏的是哪个", answer: "手里这个", quote: "就是这个坏了" }], open: [], owner: [] })]
  send({ type: "finish" })
  await sees(got, { type: "report", report: { confirmed: [{ question: "坏的是哪个", answer: "手里这个", quote: "就是这个坏了" }], open: [], owner: [] } })
  expect(sounds).toEqual([])
  await vi.waitFor(() => { expect(socket.readyState).toBeGreaterThan(1) })
})

it("holds phone calls only with a model that thinks, and only for a valid task", async () => {
  runtimeEnv.CALL_LIVE_MODELBEST_API_KEY = "modelbest-test"
  expect((await prepare(crypto.randomUUID(), { ...phone, goal: " " })).status).toBe(400)
  delete runtimeEnv.CALL_QUICK_API_KEY
  expect((await prepare(crypto.randomUUID(), phone)).status).toBe(501)
  expect((await prepare(crypto.randomUUID())).status).toBe(200)
})
