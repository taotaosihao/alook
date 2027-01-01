import { packCallSound, type CallClientMessage, type CallServerMessage } from "@alook/shared/call-live"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { CallAudio, CallAudioEvents } from "./call-audio"
import { LiveCall, type CallRequest } from "./live-call"

class Socket {
  readyState = 0
  binaryType = ""
  sent: (CallClientMessage | ArrayBuffer)[] = []
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onmessage: ((event: { data: string | ArrayBuffer }) => void) | null = null
  send(data: string | ArrayBuffer) { this.sent.push(typeof data === "string" ? JSON.parse(data) as CallClientMessage : data) }
  open() { this.readyState = 1; this.onopen?.() }
  say(message: CallServerMessage) { this.onmessage?.({ data: JSON.stringify(message) }) }
  sound(id: number) { this.onmessage?.({ data: packCallSound(id, new Uint8Array(4)).buffer as ArrayBuffer }) }
  close() { this.readyState = 3; this.onclose?.() }
}

const calls: LiveCall[] = []

async function setup({ connect, microphone = () => Promise.resolve() }: { connect?: () => Promise<WebSocket>; microphone?: () => Promise<void> } = {}) {
  const sockets: Socket[] = []
  let heard!: CallAudioEvents
  const audio = { openMicrophone: vi.fn(microphone), setMuted: vi.fn(), play: vi.fn(), finish: vi.fn(), clear: vi.fn(), resume: vi.fn(), close: vi.fn() } satisfies CallAudio
  let finishReading = () => {}
  const speech = { listen: vi.fn(), pause: vi.fn(), hush: vi.fn(() => { finishReading() }), end: vi.fn(), speak: vi.fn(() => new Promise<void>((resolve) => { finishReading = resolve })) }
  let view: string | null = null
  const options = {
    bot: { id: "main", name: "Fern" },
    notSent: "没有送到",
    language: "zh-CN" as const,
    history: [{ role: "user" as const, text: "早" }],
    connect: vi.fn(connect ?? (() => {
      const socket = new Socket()
      sockets.push(socket)
      return Promise.resolve(socket as unknown as WebSocket)
    })),
    isFinal: (error: unknown) => (error as Error).message === "501",
    openAudio: (events: CallAudioEvents) => { heard = events; return Promise.resolve(audio) },
    createSpeech: () => speech,
    look: vi.fn(),
    send: vi.fn((_request: CallRequest): Promise<{ id: string; seq: number } | null> => Promise.resolve({ id: "m0", seq: 5 })),
    takeBack: vi.fn(),
    record: vi.fn((_turns: { role: string; text: string }[], _nonce: string) => Promise.resolve(true)),
    view: () => view,
    onUnavailable: vi.fn(),
  }
  const call = new LiveCall(options)
  calls.push(call)
  await vi.advanceTimersByTimeAsync(0)
  return { call, sockets, audio, speech, options, heard: () => heard, show: (next: string | null) => { view = next; call.showView(next) }, readOut: () => { finishReading() } }
}

async function ready(duplex = true) {
  const parts = await setup()
  const socket = parts.sockets[0]!
  socket.open()
  socket.say({ type: "ready", duplex })
  return { ...parts, socket }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("WebSocket", { OPEN: 1 })
})
afterEach(() => {
  for (const call of calls.splice(0)) call.end()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("streams the microphone, plays the answer and posts the talk to the chat", async () => {
  const { call, socket, heard, audio, options } = await ready()
  expect(socket.sent[0]).toEqual({ type: "start", language: "zh-CN", history: [{ role: "user", text: "早" }], passes: true, states: true, zone: expect.any(String) })
  const sound = new ArrayBuffer(8)
  heard().onSound(sound)
  expect(socket.sent.at(-1)).toBe(sound)

  socket.say({ type: "hearing", text: "会议" })
  expect(call.getState()).toMatchObject({ phase: "listening", hearing: "会议", duplex: true })
  socket.say({ type: "asked", text: "会议哪天" })
  expect(options.look).toHaveBeenCalledOnce()
  socket.say({ type: "quick", text: "周三。" })
  socket.say({ type: "answered", text: "会议哪天", quick: "周三。", cut: "刚" })
  await vi.advanceTimersByTimeAsync(0)
  expect(options.send).toHaveBeenCalledWith({ bot: null, text: "会议哪天", quick: "周三。", cut: "刚", task: false })
  socket.sound(1)
  socket.say({ type: "said", id: 1 })
  expect(audio.play).toHaveBeenCalledWith(1, expect.objectContaining({ byteLength: 4 }))
  expect(audio.finish).toHaveBeenCalledWith(1)
  heard().onPlaying(true)
  expect(call.getState().phase).toBe("speaking")
  expect(audio.setMuted).toHaveBeenLastCalledWith(false)
  heard().onPlayed(1, 120)
  heard().onSpoken(1)
  expect(socket.sent.slice(-2)).toEqual([{ type: "played", id: 1, ms: 120 }, { type: "spoken", id: 1 }])

  call.receive([{ id: "m1", text: "是周四。" }])
  call.receive([{ id: "m1", text: "是周四。" }])
  expect(socket.sent.filter((message) => "type" in message && message.type === "reply")).toEqual([{ type: "reply", id: "m1", text: "是周四。" }])
  expect(call.getState()).toMatchObject({ waiting: false, direct: true, lines: [{ by: "caller", text: "会议哪天" }, { by: "voice", text: "周三。" }, { by: "voice", text: "是周四。" }] })
})

it("stops at once when asked to, and drops sound that was already on its way", async () => {
  const { call, socket, audio } = await ready()
  call.interrupt()
  expect(audio.clear).toHaveBeenCalledWith()
  expect(socket.sent.at(-1)).toEqual({ type: "interrupt" })
  socket.sound(1)
  expect(audio.play).not.toHaveBeenCalled()
  socket.say({ type: "clear" })
  socket.sound(2)
  expect(audio.play).toHaveBeenCalledOnce()
})

it("rests the microphone while the phone reads", async () => {
  const { call, socket, audio, speech, readOut } = await ready(false)
  socket.say({ type: "say", id: 1, text: "你好", device: true })
  await vi.advanceTimersByTimeAsync(0)
  expect(speech.speak).toHaveBeenCalledWith("你好", "zh-CN")
  expect(call.getState()).toMatchObject({ phase: "speaking", duplex: false })
  expect(audio.setMuted).toHaveBeenLastCalledWith(true)
  readOut()
  await vi.advanceTimersByTimeAsync(0)
  expect(audio.setMuted).toHaveBeenLastCalledWith(false)
  expect(socket.sent.at(-1)).toEqual({ type: "spoken", id: 1 })
})

it("sends the view only when it changes", async () => {
  const { socket, show } = await ready()
  show("/9j/a")
  show("/9j/a")
  await vi.advanceTimersByTimeAsync(3_000)
  show(null)
  expect(socket.sent.at(-1)).toEqual({ type: "blind" })
  await vi.advanceTimersByTimeAsync(2_000)
  expect(socket.sent.slice(1)).toEqual([{ type: "frame", picture: "/9j/a" }, { type: "blind" }])
})

it("tells a new session what the last one was watching for", async () => {
  const { sockets, socket } = await ready()
  socket.say({ type: "watching", what: "水开了" })
  socket.close()
  await vi.advanceTimersByTimeAsync(3_000)
  const next = sockets[1]!
  next.open()
  expect(next.sent[0]).toMatchObject({ type: "start", watch: "水开了" })
  next.say({ type: "ready", duplex: true })
  next.say({ type: "watching", what: null })
  next.close()
  await vi.advanceTimersByTimeAsync(5_000)
  sockets[2]!.open()
  expect(sockets[2]!.sent[0]).not.toHaveProperty("watch")
})

it("sends a sharp picture only of a view that is shown", async () => {
  const { call, socket, show } = await ready()
  call.showView("/9j/sharp", true)
  show("/9j/a")
  call.showView("/9j/sharp", true)
  show("/9j/a")
  expect(socket.sent.slice(1)).toEqual([{ type: "frame", picture: "/9j/a" }, { type: "frame", picture: "/9j/sharp", sharp: true }])
})

it("sends only the still authorized view on ready and never restores it after withdrawal", async () => {
  const { sockets, show } = await setup()
  const first = sockets[0]!
  first.open()
  show("/9j/a")
  show(null)
  show("/9j/b")
  expect(first.sent).toHaveLength(1)
  first.say({ type: "ready", duplex: true })
  expect(first.sent.slice(1)).toEqual([{ type: "frame", picture: "/9j/b" }])
  first.close()
  show(null)
  await vi.advanceTimersByTimeAsync(500)
  const next = sockets[1]!
  next.open()
  next.say({ type: "ready", duplex: true })
  expect(next.sent.map((message) => "type" in message && message.type)).toEqual(["start"])
})

it("goes on in a new session after a lost connection, with the talk so far", async () => {
  const { call, sockets, socket, options } = await ready()
  socket.say({ type: "answered", text: "你好", quick: "你好！" })
  socket.close()
  expect(call.getState().phase).toBe("connecting")
  call.receive([{ id: "m1", text: "补充一句。" }])
  await vi.advanceTimersByTimeAsync(500)
  sockets[1]!.open()
  expect(sockets[1]!.sent[0]).toMatchObject({ history: [{ text: "早" }, { text: "你好" }, { text: "你好！" }] })
  sockets[1]!.say({ type: "ready", duplex: true })
  expect(sockets[1]!.sent.at(-1)).toEqual({ type: "reply", id: "m1", text: "补充一句。" })
  // This server does not say what it has told, so it is not asked to say it again.
  sockets[1]!.close()
  await vi.advanceTimersByTimeAsync(5_000)
  sockets[2]!.open()
  expect(sockets[2]!.sent[0]).toMatchObject({ history: [{ text: "早" }, { text: "你好" }, { text: "你好！" }, { text: "补充一句。" }] })
  sockets[2]!.say({ type: "ready", duplex: true })
  expect(sockets[2]!.sent.filter((message) => "type" in message && message.type === "reply")).toEqual([])
  expect(options.onUnavailable).not.toHaveBeenCalled()
})

it("leaves the call to the phone when there are no live sessions or they keep failing", async () => {
  const none = await setup({ connect: () => Promise.reject(new Error("501")) })
  expect(none.options.onUnavailable).toHaveBeenCalledOnce()
  expect(none.audio.openMicrophone).not.toHaveBeenCalled()

  const failing = await setup({ connect: () => Promise.reject(new Error("502")) })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(failing.options.connect).toHaveBeenCalledTimes(4)
  expect(failing.options.onUnavailable).toHaveBeenCalledWith(expect.objectContaining({ history: [{ role: "user", text: "早" }], heardReplies: [] }))
})

it("rests after a long silence until the microphone is turned on", async () => {
  const { call, socket, options } = await ready()
  socket.say({ type: "over", reason: "idle" })
  socket.close()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(call.getState()).toMatchObject({ muted: true, phase: "listening" })
  expect(options.connect).toHaveBeenCalledOnce()
  call.setMuted(false)
  expect(options.connect).toHaveBeenCalledTimes(2)
})

it("lets the caller type when the microphone is not allowed", async () => {
  const { call, sockets, audio } = await setup({ microphone: () => Promise.reject(new Error("denied")) })
  sockets[0]!.open()
  sockets[0]!.say({ type: "ready", duplex: true })
  expect(call.getState()).toMatchObject({ phase: "typing", error: "denied" })
  call.say(" 你好 ")
  expect(sockets[0]!.sent.at(-1)).toEqual({ type: "say", text: "你好" })
  audio.openMicrophone.mockResolvedValueOnce(undefined)
  call.retryListening()
  await vi.advanceTimersByTimeAsync(0)
  expect(call.getState()).toMatchObject({ phase: "listening", error: null })
})

it("does not show listening until both the microphone and the server are ready", async () => {
  const mic = Promise.withResolvers<void>()
  const { call, sockets } = await setup({ microphone: () => mic.promise })
  sockets[0]!.open()
  sockets[0]!.say({ type: "ready", duplex: true })
  expect(call.getState().phase).toBe("connecting")
  mic.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(call.getState().phase).toBe("listening")
})

it("leaves a stalled session request for device recognition and closes a late socket", async () => {
  const connection = Promise.withResolvers<WebSocket>()
  const { call, options, audio } = await setup({ connect: () => connection.promise })
  call.setMuted(true)
  await vi.advanceTimersByTimeAsync(15_000)
  expect(options.onUnavailable).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ muted: true }))
  const socket = new Socket()
  connection.resolve(socket as unknown as WebSocket)
  await vi.advanceTimersByTimeAsync(0)
  expect(socket.readyState).toBe(3)
  expect(audio.openMicrophone).not.toHaveBeenCalled()
})

it("keeps an answer given within the call for a reconnect, without posting it to the chat", async () => {
  const { call, socket, sockets, options } = await ready()
  socket.say({ type: "asked", text: "水几度开" })
  expect(call.getState().waiting).toBe(true)
  socket.say({ type: "settled", text: "水几度开", quick: "一百度。" })
  expect(call.getState()).toMatchObject({ said: "水几度开", quick: "一百度。", waiting: false })
  expect(options.send).not.toHaveBeenCalled()
  socket.close()
  await vi.advanceTimersByTimeAsync(500)
  sockets[1]!.open()
  expect(sockets[1]!.sent[0]).toMatchObject({ type: "start", history: [
    { role: "user", text: "早" }, { role: "user", text: "水几度开" }, { role: "assistant", text: "一百度。" },
  ] })
})

it("puts what was answered in the call into the chat before the bot gets work, and the rest at the end", async () => {
  const { call, socket, options } = await ready()
  const order: string[] = []
  let recorded = (_ok: boolean) => {}
  options.record.mockImplementationOnce(() => { order.push("record"); return new Promise((resolve) => { recorded = resolve }) })
  options.send.mockImplementation(() => { order.push("send"); return Promise.resolve({ id: "m0", seq: 5 }) })
  socket.say({ type: "settled", text: "周三还是周四", quick: "周四。" })
  socket.say({ type: "answered", text: "发给张三", quick: "" })
  await vi.advanceTimersByTimeAsync(0)
  expect(order).toEqual(["record"])
  recorded(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(order).toEqual(["record", "send"])
  expect(options.record).toHaveBeenCalledWith([{ role: "user", text: "周三还是周四" }, { role: "assistant", text: "周四。" }], expect.any(String))

  // One that did not arrive goes out again with the next.
  options.record.mockResolvedValueOnce(false)
  socket.say({ type: "settled", text: "一", quick: "1" })
  socket.say({ type: "answered", text: "记下", quick: "" })
  await vi.advanceTimersByTimeAsync(0)
  expect(order).toEqual(["record", "send", "send"])
  socket.say({ type: "settled", text: "二", quick: "2" })
  call.end()
  await vi.advanceTimersByTimeAsync(0)
  const sent = options.record.mock.calls.slice(1).map(([turns, nonce]) => ({ said: turns.map(({ text }) => text), nonce }))
  expect(sent.map(({ said }) => said)).toEqual([["一", "1"], ["一", "1"], ["二", "2"]])
  expect(sent[1]!.nonce).toBe(sent[0]!.nonce)
  expect(sent[2]!.nonce).not.toBe(sent[0]!.nonce)
})

it("puts the bot's own last words into the chat with the next question, and never small talk alone", async () => {
  const { call, socket, sockets, options } = await ready()
  for (const text of ["你好呀。", "舞台上有一排乐手。", "灯光是红的。"]) socket.say({ type: "spoke", text })
  socket.say({ type: "answered", text: "查查在演什么", quick: "" })
  await vi.advanceTimersByTimeAsync(0)
  const recorded = () => options.record.mock.calls.map(([turns]) => turns.map(({ text }) => text))
  expect(recorded()).toEqual([["舞台上有一排乐手。", "灯光是红的。"]])
  for (let at = 0; at < 3; at++) {
    socket.say({ type: "spoke", text: `说${at}` })
    socket.say({ type: "settled", text: `问${at}`, quick: `答${at}` })
  }
  await vi.advanceTimersByTimeAsync(0)
  expect(recorded().slice(1)).toEqual([["说0", "问0", "答0", "说1", "问1", "答1", "说2", "问2", "答2"]])
  socket.say({ type: "spoke", text: "再见。" })
  socket.close()
  await vi.advanceTimersByTimeAsync(500)
  sockets[1]!.open()
  expect((sockets[1]!.sent[0] as { history: { text: string }[] }).history.at(-1)).toEqual({ role: "assistant", text: "再见。" })
  call.end()
  await vi.advanceTimersByTimeAsync(0)
  expect(recorded()).toHaveLength(2)
})

const replies = (socket: Socket) => socket.sent.filter((message) => "type" in message && message.type === "reply")

it("gives a result to the next session until one began to tell it", async () => {
  const { call, sockets, socket, options } = await ready()
  socket.say({ type: "ready", duplex: true, passes: true })
  socket.say({ type: "quick", text: "我请小林查。" })
  socket.say({ type: "asked", id: "t1", text: "查节目", late: true })
  expect(options.look).toHaveBeenLastCalledWith("t1")
  socket.say({ type: "passed", task: "t1", bot: { id: "lin", name: "小林" }, text: "查画面里的节目", words: "查节目", quick: "我请小林查。" })
  socket.say({ type: "passed", task: "t2", text: "改标题", quick: "" })
  await vi.advanceTimersByTimeAsync(2_000)
  expect(options.send.mock.calls.map(([request]) => request)).toEqual([
    { id: "t1", bot: "lin", text: "查画面里的节目", words: "查节目", quick: "我请小林查。", task: true },
    { id: "t2", bot: "main", text: "改标题", words: undefined, quick: "", task: true },
  ])
  // Only what another bot was asked is missing in this chat.
  expect(options.record.mock.calls.flatMap(([turns]) => turns)).toEqual([{ role: "user", text: "查节目" }])
  expect(call.getState().tasks).toMatchObject([{ id: "t1", message: { id: "m0", seq: 5 } }, { id: "t2" }])

  call.receive([{ id: "r1", text: "叫《秧BOT》", tasks: ["t1"] }])
  expect(call.getState()).toMatchObject({ direct: false, lines: [{ by: "caller", text: "查节目" }, { by: "voice", text: "我请小林查。" }, { by: { id: "lin", name: "小林" }, text: "叫《秧BOT》" }] })
  const result = { type: "reply", id: "r1", text: "叫《秧BOT》", tasks: ["t1"] }
  expect(replies(socket)).toEqual([result])
  socket.say({ type: "dropped", tasks: ["t2"] })
  socket.close()
  await vi.advanceTimersByTimeAsync(500)
  const next = sockets[1]!
  next.open()
  expect(next.sent[0]).toMatchObject({ type: "start", open: [{ id: "t2", bot: "main", text: "改标题", seconds: 2, quiet: true }] })
  next.say({ type: "ready", duplex: true, passes: true })
  expect(replies(next)).toEqual([result])
  next.say({ type: "told", id: "r1" })
  next.close()
  await vi.advanceTimersByTimeAsync(1_500)
  const last = sockets[2]!
  last.open()
  expect(last.sent[0]).toMatchObject({ history: [{ text: "早" }, { text: "查节目" }, { text: "我请小林查。" }, { text: "改标题" }, { text: "叫《秧BOT》" }] })
  last.say({ type: "ready", duplex: true, passes: true })
  expect(replies(last)).toEqual([])
  call.end()
  await vi.advanceTimersByTimeAsync(0)
  expect(options.record.mock.lastCall![0]).toEqual([{ role: "assistant", text: "小林: 叫《秧BOT》" }])
})

it("tells another bot what was said before when the request alone does not say what it is about", async () => {
  const { call, socket, options } = await ready()
  socket.say({ type: "ready", duplex: true, passes: true })
  const lin = { id: "lin", name: "小林" }
  socket.say({ type: "settled", text: "标题是什么颜色", quick: "是红色。" })
  socket.say({ type: "passed", task: "t1", bot: lin, text: "你让小林去改一下", quick: "" })
  socket.say({ type: "passed", task: "t2", bot: lin, text: "让小林查一下明天上海的天气", quick: "" })
  socket.say({ type: "passed", task: "t3", text: "把它改成蓝色", quick: "" })
  await vi.advanceTimersByTimeAsync(2_000)
  // Not what was in the chat before the call, and nothing for the bot of the call, which has the record.
  expect(options.send.mock.calls.map(([{ before }]) => before)).toEqual([[{ role: "user", text: "标题是什么颜色" }, { role: "assistant", text: "是红色。" }], undefined, undefined])
  call.end()
})

it("says so when a request did not reach the bot", async () => {
  const { call, socket, options } = await ready()
  socket.say({ type: "ready", duplex: true, passes: true })
  options.send.mockResolvedValueOnce(null)
  socket.say({ type: "asked", id: "t1", text: "查节目" })
  socket.say({ type: "passed", task: "t1", text: "查节目", quick: "" })
  await vi.advanceTimersByTimeAsync(0)
  expect(call.getState()).toMatchObject({ sendFailed: true, tasks: [{ id: "t1", done: true }], lines: [{ by: "caller" }] })
  expect(replies(socket)).toEqual([{ type: "reply", id: "unsent-t1", text: "没有送到", tasks: ["t1"] }])
})

it("does not have a result told that came while the line was down and nobody wants any more", async () => {
  const { call, sockets, socket } = await ready()
  socket.say({ type: "ready", duplex: true, passes: true })
  for (const task of ["t1", "t2"]) socket.say({ type: "passed", task, text: task, quick: "" })
  socket.say({ type: "dropped", tasks: ["t1"] })
  socket.close()
  call.receive([{ id: "r1", text: "明天有雨", tasks: ["t1"] }, { id: "r2", text: "叫《秧BOT》", tasks: ["t2"] }])
  await vi.advanceTimersByTimeAsync(500)
  sockets[1]!.open()
  sockets[1]!.say({ type: "ready", duplex: true, passes: true })
  expect(sockets[1]!.sent.filter((message) => "type" in message && message.type === "reply")).toEqual([{ type: "reply", id: "r2", text: "叫《秧BOT》", tasks: ["t2"] }])
})

it("tells the server how far the bots are, when it wants to know and only when that changes", async () => {
  const { call, sockets, socket, options } = await ready()
  const progress = (one = socket) => one.sent.filter((message) => "type" in message && message.type === "progress")
  const bots = (lin: { online: boolean; working: boolean }) => new Map([["main", { online: true, working: false }], ["lin", lin]])
  call.follow([], bots({ online: false, working: false }), true)
  expect(progress()).toEqual([])
  socket.say({ type: "ready", duplex: true, passes: true, states: true })
  expect(progress()).toEqual([{ type: "progress", tasks: [], away: ["lin"] }])
  call.follow([], bots({ online: true, working: true }), true)
  socket.say({ type: "passed", task: "t1", bot: { id: "lin", name: "小林" }, text: "查节目", quick: "" })
  await vi.advanceTimersByTimeAsync(0)
  for (const working of [true, true, false, true]) call.follow([], bots({ online: true, working }), true)
  expect(progress().slice(1)).toEqual([
    { type: "progress", tasks: [], away: [] },
    ...["busy", "waiting", "begun"].map((stage) => ({ type: "progress", tasks: [{ id: "t1", stage }], away: [] })),
  ])
  expect(call.getState().tasks).toMatchObject([{ id: "t1", stage: "begun" }])

  // A new session hears it with the start, and everything again once it is ready.
  socket.close()
  await vi.advanceTimersByTimeAsync(500)
  sockets[1]!.open()
  expect(sockets[1]!.sent[0]).toMatchObject({ type: "start", open: [{ id: "t1", bot: "lin", stage: "begun" }] })
  sockets[1]!.say({ type: "ready", duplex: true, passes: true, states: true })
  expect(progress(sockets[1]!)).toEqual([{ type: "progress", tasks: [{ id: "t1", stage: "begun" }], away: [] }])
  expect(options.takeBack).not.toHaveBeenCalled()
})

it("gives a task to another bot with all that the first one was told", async () => {
  const { call, socket, options } = await ready()
  socket.say({ type: "ready", duplex: true, passes: true, states: true })
  socket.say({ type: "settled", text: "台上是秧BOT", quick: "对。" })
  socket.say({ type: "passed", task: "t1", bot: { id: "lin", name: "小林" }, text: "查它的名字", words: "让小林查一下它", quick: "" })
  await vi.advanceTimersByTimeAsync(0)
  const before = [{ role: "user", text: "台上是秧BOT" }, { role: "assistant", text: "对。" }]
  expect(options.send.mock.lastCall![0]).toEqual({ id: "t1", bot: "lin", text: "查它的名字", words: "让小林查一下它", quick: "", before, task: true })
  socket.say({ type: "settled", text: "查好了没", quick: "还没开始。" })
  socket.say({ type: "passed", task: "t2", bot: { id: "wang", name: "小王" }, text: "查它的名字", words: "换小王吧", quick: "", instead: "t1" })
  await vi.advanceTimersByTimeAsync(0)
  expect(options.send.mock.lastCall![0]).toEqual({ id: "t2", instead: { id: "t1", name: "小林" }, bot: "wang", text: "查它的名字", words: "让小林查一下它", quick: "", before, task: true })
  expect(options.takeBack).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "t1", bot: { id: "lin", name: "小林" } }), "小王")
  expect(call.getState().tasks).toMatchObject([{ id: "t1", quiet: true, done: true }, { id: "t2" }])
  // The first one was quicker after all. It is kept, but not told.
  call.receive([{ id: "r1", text: "叫《秧BOT》", tasks: ["t1"] }])
  expect(socket.sent.filter((message) => "type" in message && message.type === "reply")).toEqual([])
})
