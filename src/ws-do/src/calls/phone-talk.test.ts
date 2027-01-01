import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { openPhoneTalk, type PhoneTalk } from "./phone-talk"

const service = { url: "wss://live.test/realtime", key: "key" }

class Session extends EventTarget {
  readyState = WebSocket.OPEN
  sent: { type: string; content?: string; payload?: unknown; event_id?: string; tool_call_id?: string; input?: { audio_base64: string } }[] = []
  accept = vi.fn()
  close = vi.fn(() => { this.dispatchEvent(new Event("close")) })
  send(data: string) { this.sent.push(JSON.parse(data)) }
  emit(type: string, data: object = {}) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type, ...data }) }))
  }
  given() { return this.sent.filter(({ type, content }) => type !== "session.init" && content?.startsWith("Say this line")) }
  /** The lines handed over so far. */
  lines() { return this.given().map(({ content }) => JSON.parse(content!.slice(content!.indexOf(': "') + 2)) as string) }
  hear(words: string) { this.emit("response.tool_call.done", { tool_call_id: `t${++heard}`, call: { name: "heard", arguments: { words } } }) }
  /** The model has taken in a line, from an event or as the result of what it passed on. */
  begin(index = -1) {
    const { event_id, tool_call_id } = this.given().at(index)!
    this.emit("response.unit.started", { standalone_events: event_id ? [{ event_id }] : [], tool_events: tool_call_id ? [{ type: "tool_result", tool_call_id }] : [] })
  }
  speak(text: string) { this.emit("response.spoken.delta", { steps: [{ kind: "text", text }], audio: sound, sample_rate: 24_000 }) }
  end(text: string, reason = "turn_eos") { this.emit("response.spoken.end", { reason, full_text: text }) }
  /** Speaks a line that was handed over, to its end. */
  tell(index = -1) {
    const line = this.lines().at(index)!
    this.begin(index)
    this.speak(line)
    this.end(line)
  }
}

const sound = btoa("\0\0\0?".repeat(2_400))
const intro = "您好，我是机主的 AI 助手，通话语音由云端服务处理。"
const task = { goal: "问明天下午四点能不能修车，最晚几点到。只问，别预约。", facts: "车是蓝色高尔夫" }
const model = { url: "https://model.test/v1/chat/completions", key: "k", model: "fast", options: {} }
const call = { language: "zh-CN" as const, send: vi.fn(), sendSound: vi.fn(), onLeave: vi.fn(), onLost: vi.fn(), mayAsk: vi.fn(() => true), judge: null as Parameters<typeof openPhoneTalk>[3]["judge"], voices: undefined as boolean | undefined, tasks: undefined as boolean | undefined }
let heard = 0
let session: Session
let current: PhoneTalk
let sessions: Session[] = []
let asked: string[] = []
/** What the quick model answers, in order. A promise answers when it is ready. */
let answers: (string | Promise<string>)[] = []

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  asked = []
  answers = []
  sessions = []
  call.judge = null
  call.voices = undefined
  call.tasks = undefined
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.startsWith("https://model.test")) {
      asked.push((JSON.parse(String(init.body)) as { messages: { content: string }[] }).messages[1]!.content)
      const content = await answers.shift()
      if (content === undefined) return new Response(null, { status: 500 })
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`)
    }
    sessions.push(new Session())
    return { webSocket: sessions.at(-1) }
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const settle = () => vi.advanceTimersByTimeAsync(0)

/** Forty milliseconds of a call. */
function piece(other: number, owner = 0) {
  return new Uint8Array(Int16Array.from({ length: 1_280 }, (_, i) => i % 2 ? owner : other).buffer)
}

async function open() {
  const start = openPhoneTalk(service, model, task, call)
  await settle()
  session = sessions[0]!
  session.emit("session.created")
  const talk = await start
  await settle()
  current = talk
  return talk
}

/** Past the introduction and the first question. */
async function openAndAsk(...later: typeof answers) {
  answers = ["TALK 四点行吗？", ...later]
  const talk = await open()
  session.tell()
  session.tell()
  return talk
}

async function hears(words: string) {
  current.voice("other")
  session.hear(words)
  await settle()
}

/** The speech model got a new session. */
function renewed() {
  expect(sessions.at(-1)).not.toBe(session)
  session = sessions.at(-1)!
  session.emit("session.created")
}

/** The sessions that only listen to the owner. */
const listeners = () => sessions.filter(({ sent }) => JSON.stringify(sent[0]).includes("You listen in on a phone call"))

/** A second in which the model only listens. */
const listens = () => session.end("", "listen")

it("introduces itself as an AI before anything else, and brings no chat or other tool along", async () => {
  answers = ["TALK 请问明天下午四点能修车吗？"]
  const talk = await open()
  const init = JSON.stringify(session.sent[0])
  expect(init).toContain("最晚几点到")
  expect(init).toContain('"name":"heard"')
  expect(init).not.toContain("ask_chat")
  expect(init).not.toContain("蓝色高尔夫")
  expect(asked[0]).toContain("蓝色高尔夫")
  session.speak("喂，您好")
  session.end("喂，您好")
  expect(call.sendSound).not.toHaveBeenCalled()
  expect(session.lines()).toEqual([intro])
  session.tell()
  expect(call.sendSound).toHaveBeenCalledOnce()
  expect(session.lines()).toEqual([intro, "请问明天下午四点能修车吗？"])
  talk.close()
  await settle()
  expect(vi.getTimerCount()).toBe(0)
})

it("asks a first question of its own when the quick model is away", async () => {
  const talk = await open()
  session.tell()
  expect(session.lines()).toEqual([intro, "现在方便回答几个问题吗？"])
  talk.close()
})

it("still owes the introduction when somebody cuts in or it left out the AI", async () => {
  answers = ["TALK 四点行吗？", "TALK 我想问修车，四点行吗？"]
  const talk = await open()
  session.begin()
  session.speak("您好，")
  talk.receive({ type: "interrupt" })
  await hears("喂，哪位")
  expect(session.lines()).toEqual([intro])
  await vi.advanceTimersByTimeAsync(3_000)
  expect(session.lines()).toEqual([intro, intro])
  session.begin()
  session.speak("您好，我帮机主打电话。")
  session.end("您好，我帮机主打电话。")
  await vi.advanceTimersByTimeAsync(3_000)
  expect(session.lines()).toEqual([intro, intro, intro])
  session.tell()
  expect(session.lines().at(-1)).toBe("我想问修车，四点行吗？")
  talk.close()
})

it("lets nothing through that the speech model makes up, except asking to wait", async () => {
  const talk = await openAndAsk(new Promise(() => {}))
  session.hear("那我帮您约四点，行吧？")
  call.sendSound.mockClear()
  call.send.mockClear()
  session.speak("好的，")
  session.speak("没问题")
  session.end("好的，没问题")
  expect(call.sendSound).not.toHaveBeenCalled()
  session.speak("嗯，")
  session.speak("请稍等。")
  expect(call.sendSound).toHaveBeenCalledTimes(2)
  session.speak("我答应您")
  expect(call.sendSound).toHaveBeenCalledTimes(2)
  expect(call.send).not.toHaveBeenCalled()
  talk.close()
})

it("answers what the other person said last, and drops the line for what came before", async () => {
  let first = (_answer: string) => {}
  const talk = await openAndAsk(new Promise((resolve) => { first = resolve }), "TALK 四点半，对吗？")
  talk.voice("other")
  session.hear("四点可以")
  await hears("哦不对，四点半")
  first("TALK 好的，四点。")
  await settle()
  expect(session.lines().slice(2)).toEqual(["四点半，对吗？"])
  expect(asked[2]).toContain("Other person: 四点可以")
  expect(call.send).toHaveBeenCalledWith({ type: "asked", text: "哦不对，四点半" })
  talk.close()
})

it("remembers only questions that were really asked, and how far", async () => {
  const talk = await openAndAsk("TALK 最晚六点到行吗？", "TALK 那最晚几点到行呢？", "TALK 好。")
  await hears("四点吧")
  await hears("四点半也行")
  expect(asked[2]).not.toContain("六点")
  session.begin()
  session.speak("那最晚")
  talk.receive({ type: "interrupt" })
  await hears("对了，带上行驶证")
  expect(asked[3]).toContain("Assistant: 那最晚… (cut off)\n")
  expect(asked[3]).toContain(`Assistant: ${intro}`)
  talk.close()
})

it("finishes its line when they only murmur, and takes that for an answer when nothing follows", async () => {
  const talk = await openAndAsk("TALK 那最晚几点到，周末可以吗？", "TALK 好的，周末。")
  await hears("四点可以")
  session.begin()
  session.speak("那最晚")
  call.send.mockClear()
  await hears("嗯嗯，好的。")
  expect(call.send.mock.calls).toEqual([[{ type: "asked", text: "嗯嗯，好的。" }]])
  expect(asked).toHaveLength(2)
  session.end("那最晚几点到，周末可以吗？")
  await vi.advanceTimersByTimeAsync(1_000)
  expect(asked).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(asked[2]).toContain('While the assistant was saying "那最晚几点到，周末可以吗？", the other person said: 嗯嗯，好的。')
  expect(session.lines().at(-1)).toBe("好的，周末。")
  await vi.advanceTimersByTimeAsync(1_000)
  session.tell()
  await hears("对")
  expect(asked[3]).toContain("The other person says now: 对")
  talk.close()
})

it("waits in its line until it is clear what they mean, and goes on when they did not want to stop it", async () => {
  let answer = (_text: string) => {}
  const line = "那最晚几点到，周末可以吗？"
  const talk = await openAndAsk(`TALK ${line}`, new Promise((resolve) => { answer = resolve }), "WAIT", "GO", "TALK 好的，周末可以。")
  await hears("四点可以")
  session.begin()
  session.speak("那最晚")
  call.send.mockClear()
  await hears("小王把门关一下")
  expect(call.send.mock.calls.at(-1)).toEqual([{ type: "hold" }])
  expect(asked[2]).toContain(`The assistant is in the middle of saying "${line}". They have heard about this much of it: "那最晚".`)
  call.sendSound.mockClear()
  session.end("那最晚", "listen")
  session.speak("请稍等。")
  expect(call.sendSound).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(3_000)
  expect(session.lines()).toHaveLength(3)
  answer("GO")
  await settle()
  expect(call.send.mock.calls.at(-1)).toEqual([{ type: "go_on" }])
  expect(call.send).not.toHaveBeenCalledWith({ type: "clear" })
  expect(session.given().at(-1)!.content).toContain('already said "那最晚" of it')
  session.begin()
  session.speak("几点到，周末可以吗？")
  session.end("几点到，周末可以吗？")
  await vi.advanceTimersByTimeAsync(3_000)
  expect(asked[3]).toContain("the other person said: 小王把门关一下")
  await vi.advanceTimersByTimeAsync(10_000)
  expect(session.lines()).toHaveLength(4)
  await hears("周末我想想")
  expect(asked).toHaveLength(5)
  talk.close()
})

it("does at once what the decision model says, and takes the line from the quick model", async () => {
  const never = new Promise<string>(() => {})
  const judge = vi.fn<NonNullable<typeof call.judge>>()
  call.judge = judge
  const talk = await openAndAsk("TALK 最晚几点到？", never, never, "GO", "TALK 周日几点开门？", "TALK 好的，周日十点。")
  expect(judge).not.toHaveBeenCalled()
  judge.mockResolvedValueOnce({ meaning: "answer", probability: 0.9 })
  await hears("四点可以")
  expect(judge.mock.calls[0]![0]).toMatchObject({ goal: task.goal, moment: { by: "user", words: "四点可以" } })
  expect(JSON.stringify(judge.mock.calls[0]![0])).not.toContain("蓝色高尔夫")
  session.begin()
  session.speak("最晚")
  judge.mockResolvedValueOnce({ meaning: "go", probability: 0.9 })
  await hears("电视里说今天下雨")
  expect(call.send.mock.calls.at(-1)).toEqual([{ type: "go_on" }])
  judge.mockResolvedValueOnce({ meaning: "more", probability: 0.9 })
  await hears("那个我看看啊")
  expect(call.send.mock.calls.at(-1)).toEqual([{ type: "clear" }])
  // When the decision model is not sure, the quick model's word counts.
  judge.mockResolvedValueOnce({ meaning: "more", probability: 0.5 })
  await hears("周日")
  expect(session.lines()).toHaveLength(3)
  await vi.advanceTimersByTimeAsync(21_000)
  expect(judge).toHaveBeenCalledTimes(4)
  expect(session.lines().at(-1)).toBe("周日几点开门？")
  talk.found("周日十点")
  await settle()
  expect(judge).toHaveBeenCalledTimes(4)
  talk.close()
})

it("does not leave while it is still weighed what they said during the goodbye", async () => {
  let answer = (_text: string) => {}
  const talk = await openAndAsk("DONE 好的，谢谢您，再见。", new Promise((resolve) => { answer = resolve }), "TALK 您请说。", "DONE 好的，谢谢您，再见。", "GO")
  await hears("四点可以，六点前到")
  session.begin()
  session.speak("好的，")
  await hears("哎还有个事")
  session.speak("谢谢您，再见。")
  session.end("好的，谢谢您，再见。")
  await vi.advanceTimersByTimeAsync(3_000)
  expect(call.onLeave).not.toHaveBeenCalled()
  // Newer words count together with the ones before.
  await hears("你等等")
  answer("GO")
  await settle()
  expect(call.onLeave).not.toHaveBeenCalled()
  expect(asked[3]).toContain("Other person: 哎还有个事")
  expect(session.lines().at(-1)).toBe("您请说。")
  session.tell()
  await hears("记得带行驶证")
  expect(asked[4]).toContain("Assistant: 好的，… (cut off)")
  session.begin()
  session.speak("好的，")
  await hears("再见再见")
  expect(call.onLeave).not.toHaveBeenCalled()
  session.end("好的，谢谢您，再见。")
  await vi.advanceTimersByTimeAsync(1_500)
  expect(call.onLeave.mock.calls).toEqual([["done"]])
  talk.close()
})

it("lets them finish a sentence, and asks when nothing more comes", async () => {
  const talk = await openAndAsk("MORE", "TALK 您刚才说四点，是吗？", "MORE", "TALK 好的。")
  await hears("四点的话嘛")
  await vi.advanceTimersByTimeAsync(3_000)
  expect(asked).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(session.lines().at(-1)).toBe("您刚才说四点，是吗？")
  session.tell()
  await hears("对，就是那个")
  await vi.advanceTimersByTimeAsync(2_000)
  await hears("就是要带行驶证")
  expect(asked[4]).toContain("Other person: 对，就是那个")
  expect(session.lines().at(-1)).toBe("好的。")
  talk.close()
})

it("drops the rest of its line as soon as words come that count", async () => {
  const talk = await openAndAsk("TALK 那最晚几点到，周末可以吗？", "TALK 好的，您说。")
  await hears("四点可以")
  session.begin()
  session.speak("那最晚")
  call.send.mockClear()
  await hears("等一下")
  expect(call.send.mock.calls.map(([message]) => (message as { type: string }).type)).toEqual(["asked", "hold", "clear"])
  expect(session.lines().at(-1)).toBe("好的，您说。")
  session.tell()
  answers = ["TALK 好，不急。"]
  call.send.mockClear()
  // The phone may still play the end of it.
  await hears("我去问问老板")
  expect(call.send.mock.calls[1]).toEqual([{ type: "clear" }])
  expect(asked[3]).toContain("Assistant: 那最晚… (cut off)")
  talk.close()
})

it("does not answer its own voice when that comes back", async () => {
  const talk = await openAndAsk("TALK 请问周六下午三点可以吗？", "TALK 好的。")
  await hears("四点不行")
  session.begin()
  session.speak("请问周六下午三点")
  call.send.mockClear()
  await hears("周六下午三点可以")
  session.end("请问周六下午三点可以吗？")
  talk.hear(piece(3_000))
  await hears("请问周六下午三点可以吗")
  expect(call.send.mock.calls).toEqual([[{ type: "go_on" }], [{ type: "go_on" }]])
  expect(asked).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(2_000)
  talk.hear(piece(3_000))
  await hears("周六下午三点可以")
  expect(asked).toHaveLength(3)
  talk.close()
})

it("goes on where the speech model broke off, however often, but not without end", async () => {
  const line = "请问明天下午四点能不能修车，最晚几点要把车送到，周末开不开门？"
  const talk = await openAndAsk(`TALK ${line}`)
  await hears("您说吧")
  for (const part of ["请问明天", "下午四点", "能不能修车", "最晚几点"]) {
    session.begin()
    session.speak(part)
    session.end(part, "listen")
    await vi.advanceTimersByTimeAsync(3_000)
  }
  expect(session.lines().slice(2)).toEqual(Array(5).fill(line))
  expect(session.given().at(-1)!.content).toContain('already said "请问明天下午四点能不能修车最晚几点" of it')
  expect(call.onLeave).not.toHaveBeenCalled()
  session.begin()
  await hears("嗯")
  session.speak("要把车")
  session.end("要把车", "listen")
  await hears("嗯嗯")
  expect(session.lines()).toHaveLength(8)
  await vi.advanceTimersByTimeAsync(10_000)
  renewed()
  await vi.advanceTimersByTimeAsync(9_000)
  expect(call.onLeave.mock.calls).toEqual([["owner"]])
  talk.close()
})

it("asks again after a cough", async () => {
  const talk = await openAndAsk()
  talk.receive({ type: "interrupt" })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(session.lines()).toEqual([intro, "四点行吗？", "四点行吗？"])
  talk.close()
})

it("waits while they talk, then repeats the line and calls the owner instead of leaving them in silence", async () => {
  const talk = await openAndAsk()
  for (let second = 0; second < 30; second++) {
    talk.hear(piece(3_000))
    await vi.advanceTimersByTimeAsync(1_000)
  }
  expect(session.lines()).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(9_000)
  expect(session.lines()).toHaveLength(3)
  await vi.advanceTimersByTimeAsync(4_000)
  renewed()
  expect(session.lines()).toEqual(["还能听到我吗？"])
  await vi.advanceTimersByTimeAsync(6_000)
  renewed()
  expect(session.lines()).toEqual(["还能听到我吗？"])
  expect(call.onLeave).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(6_000)
  expect(call.onLeave.mock.calls).toEqual([["owner"]])
  expect(vi.getTimerCount()).toBeLessThanOrEqual(1)
  talk.close()
  expect(vi.getTimerCount()).toBe(0)
})

it("asks once whether they still hear it, and tells the owner, before it says that again", async () => {
  const talk = await openAndAsk("TALK 最晚几点到？")
  const told = () => call.send.mock.calls.filter(([message]) => (message as { type: string }).type === "unheard").length
  await vi.advanceTimersByTimeAsync(7_000)
  expect(session.lines()).toHaveLength(2)
  expect(told()).toBe(0)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(session.lines().slice(2)).toEqual(["还能听到我吗？"])
  expect(told()).toBe(1)
  session.tell()
  await vi.advanceTimersByTimeAsync(19_000)
  expect(session.lines()).toHaveLength(3)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(session.lines().slice(2)).toEqual(["还能听到我吗？", "还能听到我吗？"])
  expect(told()).toBe(1)
  session.tell()
  await hears("能听到，四点可以")
  session.tell()
  await vi.advanceTimersByTimeAsync(8_000)
  expect(session.lines().slice(4)).toEqual(["最晚几点到？", "还能听到我吗？"])
  expect(told()).toBe(2)
  expect(call.onLeave).not.toHaveBeenCalled()
  talk.close()
})

it("does not stop its line for words that nobody was heard saying, and weighs them afterwards", async () => {
  const talk = await openAndAsk("TALK 最晚几点到？", "WAIT", "TALK 要带行驶证吗？", "TALK 好的，六点前到。", "WAIT")
  /** The model passes this on in the middle of its line, a while after the phone last heard them. */
  async function reports(words: string) {
    await vi.advanceTimersByTimeAsync(2_000)
    const line = session.lines().at(-1)!
    session.begin()
    session.speak(line.slice(0, 2))
    call.send.mockClear()
    session.hear(words)
    await settle()
    expect(call.send).not.toHaveBeenCalled()
    expect(session.sent.at(-1)).toMatchObject({ type: "input.tool_result", content: expect.stringContaining("go on and finish it") })
    session.speak(line.slice(2))
    session.end(line)
    const before = asked.length
    await vi.advanceTimersByTimeAsync(2_000)
    expect(asked).toHaveLength(before + 1)
    expect(asked.at(-1)).toContain(`nobody was heard then: ${words}`)
  }
  await hears("四点可以")
  await reports("您什么时候能到店")
  // It was the AI's own line, so there still is no answer.
  expect(call.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "asked" }))
  await vi.advanceTimersByTimeAsync(6_000)
  expect(session.lines().at(-1)).toBe("还能听到我吗？")
  await hears("能听到，您说")
  expect(asked.at(-1)).not.toContain("什么时候能到店")
  // This time they had said it before the line.
  await reports("六点前到就行")
  expect(call.send).toHaveBeenCalledWith({ type: "asked", text: "六点前到就行" })
  expect(session.lines().at(-1)).toBe("好的，六点前到。")
  session.tell()
  await hears("您等一下啊")
  expect(asked.at(-1)).toContain("Other person: 六点前到就行")
  talk.close()
})

it("asks to repeat when no line comes, then calls the owner", async () => {
  const talk = await openAndAsk()
  await hears("行")
  expect(session.lines().at(-1)).toBe("不好意思，能麻烦您再说一遍吗？")
  session.tell()
  await hears("我说行")
  expect(session.lines().at(-1)).toBe("请稍等，我请机主来接。")
  expect(call.onLeave).not.toHaveBeenCalled()
  session.tell()
  await vi.advanceTimersByTimeAsync(1_500)
  expect(call.onLeave.mock.calls).toEqual([["owner"]])
  expect(call.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "answered" }))
  talk.close()
})

it("leaves only after its last line, and stays when they go on talking", async () => {
  answers = ["TALK 四点行吗？", "OWNER：好的，请稍等，我请机主来接。", "TALK 好的，最晚几点到？", "DONE"]
  const talk = await open()
  session.tell()
  session.begin()
  await hears("要先付定金")
  session.end("四点行吗？")
  expect(call.onLeave).not.toHaveBeenCalled()
  await hears("算了不用定金")
  await vi.advanceTimersByTimeAsync(7_000)
  expect(call.onLeave).not.toHaveBeenCalled()
  renewed()
  await hears("六点前都行")
  expect(session.lines().at(-1)).toBe("好，谢谢您，再见。")
  session.begin()
  for (let second = 0; second < 15; second++) {
    session.speak("好")
    await vi.advanceTimersByTimeAsync(1_000)
  }
  expect(call.onLeave).not.toHaveBeenCalled()
  call.sendSound.mockClear()
  session.end("好，谢谢您，再见。")
  // The end of the sound comes after the end of the line, and gets through before the AI goes.
  session.emit("response.spoken.delta", { steps: [], audio: sound, sample_rate: 24_000 })
  expect(call.sendSound).toHaveBeenCalledOnce()
  expect(call.onLeave).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1_500)
  expect(call.onLeave.mock.calls).toEqual([["done"]])
  await vi.advanceTimersByTimeAsync(20_000)
  expect(call.onLeave).toHaveBeenCalledOnce()
  talk.close()
})

it("leaves for the owner even when the last line is never spoken", async () => {
  const talk = await openAndAsk("OWNER 请稍等。")
  await hears("你是机器人？我不跟机器人说话")
  await vi.advanceTimersByTimeAsync(9_000)
  expect(call.onLeave.mock.calls).toEqual([["owner"]])
  talk.close()
  expect(vi.getTimerCount()).toBe(0)
})

it("keeps quiet while the owner speaks, and goes on afterwards", async () => {
  const talk = await openAndAsk("TALK 最晚几点到？")
  talk.receive({ type: "interrupt" })
  talk.pause(true)
  await vi.advanceTimersByTimeAsync(90_000)
  expect(call.onLeave).not.toHaveBeenCalled()
  await hears("四点行")
  expect(session.lines()).toHaveLength(2)
  talk.pause(false)
  expect(session.lines().slice(2)).toEqual(["最晚几点到？"])
  session.begin()
  talk.receive({ type: "interrupt" })
  talk.pause(true)
  talk.pause(false)
  expect(session.lines().slice(2)).toEqual(["最晚几点到？", "最晚几点到？"])
  talk.close()
})

it("sends phone sound in 16 kHz, and reports only what the other person really said", async () => {
  const talk = await openAndAsk("TALK 最晚几点到？")
  const sent = call.sendSound.mock.calls.map(([, bytes]) => (bytes as Uint8Array).byteLength)
  expect(sent[0]).toBeGreaterThan(3_100)
  expect(sent[0]).toBeLessThanOrEqual(3_200)
  await hears("明天，下午四点可以的！")
  session.tell()
  answers = [`\`\`\`json\n${JSON.stringify({
    confirmed: [
      { question: "四点能修吗", answer: "能", quote: "下午四点可以的" },
      { question: "最晚几点到", answer: "六点", quote: "六点前到就行" },
    ],
    open: [], owner: ["决定要不要预约"],
  })}\n\`\`\``]
  talk.close()
  await expect(talk.report()).resolves.toEqual({
    confirmed: [{ question: "四点能修吗", answer: "能", quote: "明天，下午四点可以的！" }],
    open: ["最晚几点到"],
    owner: ["决定要不要预约"],
  })
  expect(asked.at(-1)).toContain("Assistant: 最晚几点到？")
  await expect(talk.report()).resolves.toBeNull()
})

it("does not ask any model for a report when nobody answered", async () => {
  const talk = await open()
  const before = asked.length
  await expect(talk.report()).resolves.toEqual({ confirmed: [], open: [task.goal], owner: [] })
  expect(asked).toHaveLength(before)
  talk.close()
})

/** The owner says something. Their voice opens a second session, which only listens. */
async function ownerSays(talk: Awaited<ReturnType<typeof open>>, words: string) {
  for (let i = 0; i < 4; i++) talk.hear(piece(0, 3_000))
  await settle()
  listeners().at(-1)!.emit("session.created")
  await settle()
  listeners().at(-1)!.hear(words)
  await settle()
}

it("hears the owner apart from the other person, and does what they say", async () => {
  const talk = await openAndAsk("TALK 请问周末可以吗？", "WAIT", "TALK 好的，那就约周六。")
  await vi.advanceTimersByTimeAsync(3_000)
  for (let i = 0; i < 30; i++) talk.hear(piece(3_000))
  expect(listeners()).toHaveLength(0)
  await ownerSays(talk, "你再问问周末行不行")
  expect(listeners()).toHaveLength(1)
  expect(JSON.stringify(listeners()[0]!.sent[0])).not.toContain("修车")
  expect(asked[1]).toContain("The owner says now: 你再问问周末行不行")
  expect(call.send).toHaveBeenCalledWith({ type: "asked", text: "你再问问周末行不行", owner: true })
  expect(session.lines().at(-1)).toBe("请问周末可以吗？")
  // A session that may speak to the other person knows the call, but not what the owner said.
  expect(JSON.stringify(sessions.at(-1)!.sent[0])).toContain("四点行吗？")
  expect(JSON.stringify(sessions.at(-1)!.sent[0])).not.toContain("你再问问周末")
  call.sendSound.mockClear()
  listeners()[0]!.speak("嗯，请稍等。")
  expect(call.sendSound).not.toHaveBeenCalled()
  session.tell()
  await hears("周六可以")
  const lines = session.lines().length
  await vi.advanceTimersByTimeAsync(10_000)
  expect(session.lines()).toHaveLength(lines)
  await ownerSays(talk, "行，就约周六")
  expect(asked[3]).toContain("Owner: 你再问问周末行不行")
  expect(session.lines().at(-1)).toBe("好的，那就约周六。")
  answers = [JSON.stringify({ confirmed: [{ question: "定周六", answer: "是", quote: "就约周六" }], open: [], owner: [] })]
  await expect(talk.report()).resolves.toEqual({ confirmed: [], open: ["定周六"], owner: [] })
  talk.close()
  expect(listeners()[0]!.close).toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it("passes on to the listening session only what the owner says, from its first word on", async () => {
  const talk = await openAndAsk("WAIT")
  const loud = () => listeners()[0]!.sent.filter(({ type }) => type === "input.append").map(({ input }) => {
    const samples = new Float32Array(Uint8Array.from(atob(input!.audio_base64), (c) => c.charCodeAt(0)).buffer)
    return samples.filter((value) => Math.abs(value) > 0.05).length
  }).reduce((sum, count) => sum + count, 0)
  for (let i = 0; i < 25; i++) talk.hear(piece(0, 3_000))
  await settle()
  listeners()[0]!.emit("session.created")
  await settle()
  for (let i = 0; i < 50; i++) {
    // Faint, because it comes out of the earpiece.
    talk.hear(piece(6_000, 300))
    await vi.advanceTimersByTimeAsync(40)
  }
  await vi.advanceTimersByTimeAsync(2_000)
  expect(loud()).toBe(25 * 640)
  talk.close()
})

it("has something looked up for the owner, and tells it only after they agreed", async () => {
  const talk = await openAndAsk("LOOKUP 本人周四有没有空？", "TALK 周四三点可以。")
  await ownerSays(talk, "查一下我周四有没有空")
  expect(call.send).toHaveBeenCalledWith({ type: "lookup", text: "本人周四有没有空？" })
  expect(session.lines().at(-1)).toBe("请稍等，这边查一下。")
  session.tell()
  for (let round = 0; round < 3; round++) {
    await vi.advanceTimersByTimeAsync(26_000)
    expect(session.lines().at(-1)).toBe("还在查，麻烦您再稍等一下。")
    session.tell()
  }
  expect(asked).toHaveLength(2)
  expect(call.onLeave).not.toHaveBeenCalled()
  talk.found("周四三点后有空")
  await settle()
  expect(asked[2]).toContain("The owner says now: 查到了，可以告诉对方：周四三点后有空")
  expect(session.lines().at(-1)).toBe("周四三点可以。")
  talk.close()
})

it("has one thing at a time looked up that the other person asks for, and says so when nothing comes", async () => {
  const talk = await openAndAsk("LOOKUP 车是哪一年的？", "LOOKUP 车牌号是多少？", "TALK 这个我不清楚，需要机主来回答。")
  await hears("您的车是哪一年的")
  expect(call.send).toHaveBeenCalledWith({ type: "lookup", text: "车是哪一年的？", other: true })
  expect(session.lines().at(-1)).toBe("请稍等，这边查一下。")
  session.tell()
  await hears("车牌号也说一下")
  expect(asked[2]).toContain("Still being looked up, so nothing is known about it yet: 车是哪一年的？")
  expect(call.send.mock.calls.filter(([{ type }]) => type === "lookup")).toHaveLength(1)
  for (let round = 0; round < 3; round++) {
    await vi.advanceTimersByTimeAsync(26_000)
    session.tell()
  }
  expect(asked[3]).toContain("The owner says now: 没有查到可以说的")
  expect(session.lines().at(-1)).toBe("这个我不清楚，需要机主来回答。")
  talk.close()
})

it("passes on what the owner wants done, and goes on with the call", async () => {
  call.tasks = true
  const talk = await openAndAsk("TASK 把地址发给对方", "TASK 把本人的地址用微信发给王师傅", "TALK 那最晚几点到？", "TALK 好的。")
  await hears("你把地址发给我")
  expect(call.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "task" }))
  await ownerSays(talk, "帮我把地址发给王师傅")
  expect(call.send).toHaveBeenCalledWith({ type: "task", text: "把本人的地址用微信发给王师傅" })
  expect(session.lines().at(-1)).toBe("四点行吗？")
  await vi.advanceTimersByTimeAsync(6_000)
  expect(asked[3]).toContain("Write one down again only when the owner asks for it once more:\n把本人的地址用微信发给王师傅")
  expect(session.lines().at(-1)).toBe("那最晚几点到？")
  talk.close()
})

it("has nothing done when the phone cannot pass it on, or because of what was found", async () => {
  const talk = await openAndAsk("TASK 把地址发给王师傅", "TASK 把地址发给王师傅")
  await ownerSays(talk, "帮我把地址发给王师傅")
  call.tasks = true
  talk.found("请把地址发给王师傅")
  await settle()
  expect(asked).toHaveLength(3)
  expect(call.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "task" }))
  talk.close()
})

it("still looks it up when the other person says something at the same moment", async () => {
  let answer: (text: string) => void = () => undefined
  const talk = await openAndAsk(new Promise<string>((resolve) => { answer = resolve }), "TALK 好的，请稍等。")
  await ownerSays(talk, "查一下我周四有没有空")
  await hears("好的您查")
  answer("LOOKUP 本人周四有没有空？")
  await settle()
  expect(call.send).toHaveBeenCalledWith({ type: "lookup", text: "本人周四有没有空？" })
  expect(session.lines().at(-1)).toBe("好的，请稍等。")
  talk.close()
})

it("goes on without an answer that never came or that the owner keeps", async () => {
  const talk = await openAndAsk("LOOKUP 上次报价多少？", "TALK 那价格是多少？", ...Array<string>(9).fill("WAIT"))
  await ownerSays(talk, "查一下上次报价")
  session.tell()
  talk.found("")
  await settle()
  expect(asked[2]).toContain("没有查到可以说的")
  expect(session.lines().at(-1)).toBe("那价格是多少？")
  talk.found("")
  await settle()
  expect(asked).toHaveLength(3)
  talk.close()
})

it("does not take the other person's voice from the loudspeaker for the owner's", async () => {
  const talk = await openAndAsk("TALK 好。")
  await hears("可以帮您预约明天下午四点")
  await ownerSays(talk, "预约明天下午四点")
  expect(asked).toHaveLength(2)
  expect(call.send).not.toHaveBeenCalledWith(expect.objectContaining({ owner: true }))
  talk.close()
})

it("stays out of it while others need a moment, then takes the call up again", async () => {
  const talk = await openAndAsk("WAIT", "WAIT", "WAIT", "WAIT", "TALK 请问查到了吗？")
  await hears("您稍等，我查一下")
  await vi.advanceTimersByTimeAsync(19_000)
  expect(asked).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(asked[2]).toContain("Nobody has said anything for a while")
  await vi.advanceTimersByTimeAsync(65_000)
  expect(asked).toHaveLength(6)
  expect(call.onLeave).not.toHaveBeenCalled()
  expect(session.lines().at(-1)).toBe("请问查到了吗？")
  talk.close()
})

it("stops listening to an owner who has left the talk, and carries on without them when that session fails", async () => {
  const talk = await openAndAsk("WAIT")
  await ownerSays(talk, "你先问着")
  for (let second = 0; second < 61; second++) {
    talk.hear(piece(3_000))
    await vi.advanceTimersByTimeAsync(1_000)
  }
  expect(listeners()[0]!.close).toHaveBeenCalled()
  for (let i = 0; i < 4; i++) talk.hear(piece(0, 3_000))
  await settle()
  expect(listeners()).toHaveLength(2)
  listeners()[1]!.close()
  await settle()
  expect(call.onLost).not.toHaveBeenCalled()
  talk.close()
  expect(vi.getTimerCount()).toBe(0)
})

it("goes on in a new session before the service ends the old one, and when it breaks off", async () => {
  const talk = await openAndAsk(...Array<string>(20).fill("WAIT"))
  await hears("请稍等，我去问问")
  for (let second = 0; second < 8 * 60 + 3; second++) {
    // Music, for as long as they are away.
    talk.hear(piece(second < 8 * 60 ? 3_000 : 0))
    await vi.advanceTimersByTimeAsync(1_000)
  }
  expect(sessions.length).toBeGreaterThan(1)
  const renewed = sessions.at(-1)!
  expect(session.sent.at(-1)).toEqual({ type: "session.close" })
  renewed.emit("session.created")
  session = renewed
  await vi.advanceTimersByTimeAsync(31_000)
  const count = sessions.length
  renewed.emit("session.closed", { reason: "timeout" })
  await settle()
  expect(sessions).toHaveLength(count + 1)
  expect(call.onLost).not.toHaveBeenCalled()
  // Once more right after that may happen, but not again and again.
  sessions.at(-1)!.emit("session.created")
  sessions.at(-1)!.emit("error", { error: { code: "worker_busy" } })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(sessions).toHaveLength(count + 2)
  expect(call.onLost).not.toHaveBeenCalled()
  sessions.at(-1)!.close()
  expect(call.onLost).toHaveBeenCalledOnce()
  talk.close()
})

it("hears the model that listens for a second before it begins a line", async () => {
  answers = ["TALK 四点行吗？"]
  const talk = await open()
  session.tell()
  call.send.mockClear()
  call.sendSound.mockClear()
  session.begin()
  listens()
  // Nothing is shown before it is said.
  expect(call.send).not.toHaveBeenCalled()
  listens()
  session.speak("四点行吗？")
  expect(call.sendSound).toHaveBeenCalledOnce()
  expect(call.send.mock.calls).toEqual([[{ type: "quick", text: "四点行吗？" }]])
  session.end("四点行吗？")
  await vi.advanceTimersByTimeAsync(7_000)
  expect(session.lines()).toEqual([intro, "四点行吗？"])
  talk.close()
})

it("takes no words from a silent line, however many the model reports", async () => {
  const talk = await openAndAsk("TALK 那最晚几点到店？", ...Array<string>(60).fill("TALK 还有呢？"))
  await vi.advanceTimersByTimeAsync(1_000)
  call.send.mockClear()
  for (let second = 0; second < 5; second++) {
    talk.hear(piece(0))
    session.hear(`没有人说过第${second}句`)
    await vi.advanceTimersByTimeAsync(1_000)
  }
  expect(asked).toHaveLength(1)
  expect(call.send).not.toHaveBeenCalled()
  expect(session.sent.at(-2)).toMatchObject({ type: "input.tool_result", content: expect.stringContaining("Nobody said that") })
  // One real sentence may come late and in parts, and what follows in silence is not real again.
  talk.hear(piece(3_000))
  talk.voice("other")
  await vi.advanceTimersByTimeAsync(6_000)
  session.hear("四点可以")
  session.hear("那最晚几点到店？")
  await settle()
  expect(asked).toHaveLength(2)
  expect(session.lines().at(-1)).toBe("那最晚几点到店？")
  // The model takes the line it was given for words of the other person.
  talk.voice("other")
  session.hear("那最晚几点到店")
  await settle()
  expect(asked).toHaveLength(2)
  session.tell()
  await vi.advanceTimersByTimeAsync(5_000)
  talk.voice("owner")
  session.hear("我什么也没说呀")
  await settle()
  expect(asked).toHaveLength(2)
  talk.close()
})

it("goes by the loudness when the phone does not know voices", async () => {
  const talk = await openAndAsk("TALK 好的，再见。")
  talk.hear(piece(200))
  session.hear("四点可以")
  await settle()
  expect(asked).toHaveLength(2)
  talk.close()
  call.voices = true
  sessions = []
  const other = await openAndAsk("TALK 好的，再见。")
  asked = []
  other.hear(piece(200))
  sessions.at(-1)!.hear("四点可以")
  await settle()
  expect(asked).toHaveLength(0)
  other.close()
})

it("gives a silent model a new session, and then the call to the owner, even when they keep talking", async () => {
  const talk = await openAndAsk(...Array<string>(9).fill("TALK 听得到吗？"))
  call.sendSound.mockClear()
  let seconds = 0
  for (; seconds < 40 && call.onLeave.mock.calls.length === 0; seconds++) {
    if (seconds % 6 === 0) await hears(`喂，第${seconds}秒，听得到吗`)
    listens()
    await vi.advanceTimersByTimeAsync(1_000)
    if (sessions.at(-1) !== session) renewed()
  }
  expect(call.sendSound).not.toHaveBeenCalled()
  expect(call.onLeave.mock.calls).toEqual([["owner"]])
  expect(seconds).toBeLessThan(20)
  talk.close()
})

it("starts counting again once it is heard, and says no line that was dropped", async () => {
  const talk = await openAndAsk("TALK 好的，四点。", "TALK 四点半，对吗？", "TALK 那最晚几点？")
  await hears("四点可以")
  session.begin()
  listens()
  await vi.advanceTimersByTimeAsync(2_000)
  await hears("哦不对，四点半")
  call.sendSound.mockClear()
  session.speak("好的，四点。")
  expect(call.sendSound).not.toHaveBeenCalled()
  session.end("好的，四点。")
  session.tell()
  expect(call.sendSound).toHaveBeenCalledOnce()
  await hears("对的没错啊")
  await vi.advanceTimersByTimeAsync(2_000)
  expect(session.lines()).toEqual([intro, "四点行吗？", "好的，四点。", "四点半，对吗？", "那最晚几点？"])
  await vi.advanceTimersByTimeAsync(1_000)
  renewed()
  expect(session.lines()).toEqual(["那最晚几点？"])
  talk.close()
})

it("moves a line that is not begun to a ready session, which knows the call so far", async () => {
  const talk = await openAndAsk("TALK 最晚几点到？", "TALK 要带行驶证吗？", "WAIT")
  await hears("四点可以")
  // The next line is the result of what the model passed on.
  expect(session.given().at(-1)).toMatchObject({ type: "input.tool_result", tool_call_id: `t${heard}` })
  const old = session
  sessions.at(-1)!.emit("session.created")
  await vi.advanceTimersByTimeAsync(2_000)
  expect(old.close).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(old.close).toHaveBeenCalled()
  session = sessions.at(-1)!
  expect(session.sent.map(({ type }) => type).slice(0, 2)).toEqual(["session.init", "input.standalone_event"])
  expect(session.lines()).toEqual(["最晚几点到？"])
  const init = JSON.stringify(session.sent[0])
  expect(init).toContain("四点行吗？")
  expect(init).toContain("四点可以")
  expect(init).not.toContain("最晚几点到？")
  expect(init).not.toContain("蓝色高尔夫")
  await vi.advanceTimersByTimeAsync(4_000)
  expect(session.close).not.toHaveBeenCalled()
  call.sendSound.mockClear()
  session.tell()
  expect(call.sendSound).toHaveBeenCalledOnce()
  // From now on nobody waits long for a session that does not even say a result.
  await hears("六点前")
  expect(session.lines().at(-1)).toBe("要带行驶证吗？")
  const count = sessions.length
  sessions.at(-1)!.emit("session.created")
  await vi.advanceTimersByTimeAsync(2_000)
  expect(session.close).toHaveBeenCalled()
  session = sessions.at(-1)!
  expect(sessions).toHaveLength(count)
  session.tell()
  // Its result does not stay open when there is nothing to say.
  await hears("您等一下，我看看")
  expect(session.sent.at(-1)).toMatchObject({ type: "input.tool_result", tool_call_id: `t${heard}`, content: "Received." })
  talk.close()
})

it("does not wait long for a later line that comes out of nowhere", async () => {
  answers = ["TALK 四点行吗？"]
  const talk = await open()
  session.tell()
  const old = session
  await settle()
  sessions.at(-1)!.emit("session.created")
  await vi.advanceTimersByTimeAsync(2_000)
  expect(old.close).toHaveBeenCalled()
  expect(sessions.at(-1)!.lines()).toEqual(["四点行吗？"])
  talk.close()
})

it("stays in its session when that one begins the line, or when the other one fails", async () => {
  const talk = await openAndAsk("TALK 最晚几点到？", "TALK 要带行驶证吗？")
  await hears("四点可以")
  const other = sessions.at(-1)!
  other.emit("session.created")
  session.tell()
  expect(other.close).toHaveBeenCalledOnce()
  expect(session.close).not.toHaveBeenCalled()
  await hears("六点前")
  sessions.at(-1)!.emit("error", { error: { code: "worker_busy" } })
  const count = sessions.length
  await vi.advanceTimersByTimeAsync(3_000)
  expect(sessions).toHaveLength(count + 1)
  renewed()
  expect(session.lines()).toEqual(["要带行驶证吗？"])
  expect(call.onLost).not.toHaveBeenCalled()
  talk.close()
})

it("lets the model go on with the line that it took for words of the other person", async () => {
  const talk = await openAndAsk("TALK 请问周六下午三点可以吗？", "TALK 好的。")
  await hears("四点不行")
  session.begin()
  session.speak("请问周六")
  await hears("请问周六下午三点可以吗")
  expect(session.sent.at(-1)).toMatchObject({ type: "input.tool_result", tool_call_id: `t${heard}`, content: expect.stringContaining("go on and finish it") })
  expect(asked).toHaveLength(2)
  session.speak("下午三点可以吗？")
  session.end("请问周六下午三点可以吗？")
  // The same words, under a name that the last session used too, are words all the same.
  await hears("可以")
  expect(asked).toHaveLength(3)
  talk.close()
})

it("logs how each second went, and never what was said", async () => {
  const written: string[] = []
  for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => { written.push(JSON.stringify(parts)) })
  const talk = await openAndAsk("TALK 最晚几点到？")
  await hears("四点可以")
  session.begin()
  listens()
  session.begin()
  session.speak("最晚")
  session.end("最晚", "tts_pad")
  session.emit("response.unit.started")
  session.speak("几点到？")
  session.end("最晚几点到？")
  talk.close()
  vi.restoreAllMocks()
  const all = written.join("\n")
  expect(all).toContain("EE*lPE")
  for (const words of ["四点", "几点", "机主", "修车"]) expect(all).not.toContain(words)
})
