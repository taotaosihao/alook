import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { PhoneTalk } from "./phone-talk"
import { openPhoneWatch } from "./phone-watch"

const service = { url: "wss://live.test/realtime", key: "key" }

class Session extends EventTarget {
  readyState = WebSocket.OPEN
  sent: { type: string }[] = []
  accept = vi.fn()
  close = vi.fn(() => { this.dispatchEvent(new Event("close")) })
  send(data: string) { this.sent.push(JSON.parse(data)) }
  emit(type: string, data: object = {}) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type, ...data }) })) }
  hear(words: string) { this.emit("response.tool_call.done", { tool_call_id: crypto.randomUUID(), call: { name: "heard", arguments: { words } } }) }
  hearsOwner() { return JSON.stringify(this.sent[0]).includes("the owner of the phone") }
}

type Asked = { system: string; text: string; pictures: string[] }
const task = { goal: "看到型号、报价和破损就提醒我", facts: "", listen: true as const, rules: "报价超过 100 欧先问我" }
const model = { url: "https://model.test/v1/chat/completions", key: "k", model: "fast", options: {} }
const call = { language: "zh-CN" as const, tasks: true, send: vi.fn(), onLost: vi.fn(), mayAsk: vi.fn(() => true) }
let sessions: Session[] = []
let asked: Asked[] = []
/** What the quick model answers, in order. It fails without one. */
let answers: (string | null)[] = []
let takesPictures = true
let watch: PhoneTalk

beforeEach(async () => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  sessions = []
  asked = []
  answers = []
  takesPictures = true
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (!url.startsWith("https://model.test")) {
      sessions.push(new Session())
      return { webSocket: sessions.at(-1) }
    }
    const { messages } = JSON.parse(String(init.body)) as { messages: [{ content: string }, { content: string | { text?: string; image_url?: { url: string } }[] }] }
    const parts = typeof messages[1].content === "string" ? [{ text: messages[1].content }] : messages[1].content
    const pictures = parts.flatMap((part) => "image_url" in part && part.image_url ? [part.image_url.url.split("base64,")[1]!] : [])
    asked.push({ system: messages[0].content, text: parts.at(-1)!.text!, pictures })
    if (pictures.length > 0 && !takesPictures) return new Response(null, { status: 400 })
    const content = answers.shift()
    return content ? new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`) : new Response(null, { status: 500 })
  })
  const opening = openPhoneWatch(service, model, task, call)
  await pass(0)
  sessions[0]!.emit("session.created")
  watch = await opening
})

afterEach(() => {
  watch.close()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const show = (picture: string) => { watch.receive({ type: "frame", picture }) }
const told = (type: string) => call.send.mock.calls.map(([message]) => message as { type: string }).filter((message) => message.type === type)

async function they(words: string) {
  watch.voice("other")
  sessions[0]!.hear(words)
  await pass(0)
}

async function owner(words: string) {
  const loud = new Uint8Array(Int16Array.from({ length: 1_280 }, (_, i) => i % 2 ? 8_000 : 0).buffer)
  for (let i = 0; i < 3; i++) watch.hear(loud)
  await pass(0)
  const session = sessions.find((one) => one.hearsOwner())!
  session.emit("session.created")
  await pass(0)
  watch.voice("owner")
  session.hear(words)
  await pass(0)
}

it("writes to the owner what the task looks out for, and keeps quiet otherwise", async () => {
  answers = ["NOTE: 报价 120 欧，超过你的上限。", "NOTHING", "NOTE: 报价 120 欧，超过你的上限！"]
  await they("换这个要一百二十欧")
  expect(told("asked")).toEqual([{ type: "asked", text: "换这个要一百二十欧" }])
  await pass(2_000)
  expect(told("note")).toEqual([{ type: "note", text: "报价 120 欧，超过你的上限。" }])
  expect(asked[0]!.text).toContain("报价超过 100 欧先问我")
  expect(asked[0]!.text).toContain("Other person: 换这个要一百二十欧")
  await they("周五可以取")
  await pass(2_000)
  await they("一共一百二")
  await pass(2_000)
  expect(asked[2]!.text).toContain("Your notes so far:\n- 报价 120 欧，超过你的上限。")
  expect(told("note")).toHaveLength(1)
})

it("waits for the end of a sentence that arrives in parts, but not for ever", async () => {
  answers = ["NOTHING", "NOTHING"]
  await they("那个")
  await pass(1_000)
  await they("灯坏了")
  await pass(1_000)
  expect(asked).toHaveLength(0)
  await pass(1_000)
  expect(asked).toHaveLength(1)
  for (let i = 0; i < 9; i++) {
    await they(`第${i}句`)
    await pass(1_000)
  }
  expect(asked).toHaveLength(2)
})

it("looks at the view from when something was said, and at the newest one", async () => {
  answers = ["NOTE: 型号是 A12。"]
  show("/9j/before")
  await pass(1_000)
  show("/9j/held")
  watch.voice("other")
  await pass(1_000)
  show("/9j/after")
  sessions[0]!.hear("就是这个坏了")
  await pass(2_000)
  expect(asked[0]!.pictures).toEqual(["/9j/held", "/9j/after"])
  expect(asked[0]!.system).toContain("Never say who somebody is by their looks")
})

it("looks at a view that changed in silence only now and then, and not at one that is gone", async () => {
  answers = ["NOTE: 杯子裂了。"]
  show("/9j/a")
  await pass(10_000)
  expect(asked).toHaveLength(0)
  await pass(6_000)
  expect(asked[0]!.pictures).toEqual(["/9j/a"])
  await pass(60_000)
  expect(asked).toHaveLength(1)
  show("/9j/b")
  watch.receive({ type: "blind" })
  await pass(60_000)
  expect(asked).toHaveLength(1)
})

it("goes on by ear when the model takes no pictures", async () => {
  takesPictures = false
  answers = ["NOTE: 报价 80 欧。", "NOTHING", "NOTHING"]
  show("/9j/a")
  await they("八十欧")
  await pass(2_000)
  expect(told("note")).toEqual([{ type: "note", text: "报价 80 欧。" }])
  // It may only have been slow this once.
  expect(told("unseen")).toHaveLength(0)
  await they("现金也行")
  await pass(2_000)
  expect(told("unseen")).toHaveLength(1)
  show("/9j/b")
  await they("明天取")
  await pass(2_000)
  expect(asked.at(-1)!.pictures).toEqual([])
  expect(told("unseen")).toHaveLength(1)
})

it("does not take the pictures for the cause when the model fails altogether", async () => {
  show("/9j/a")
  await they("八十欧")
  await pass(2_000)
  expect(told("unseen")).toHaveLength(0)
})

it("answers what the owner types", async () => {
  answers = ["它写着 A12。", null]
  show("/9j/a")
  watch.receive({ type: "say", text: "他刚才拿的是什么型号？" })
  await pass(0)
  expect(told("note")).toEqual([{ type: "note", text: "它写着 A12。", answer: true }])
  expect(asked[0]!.text).toContain("The owner asks you: 他刚才拿的是什么型号？")
  watch.receive({ type: "say", text: "多少钱？" })
  await pass(0)
  expect(told("note").at(-1)).toMatchObject({ answer: true })
})

it("has things looked up for both, but done only for the owner", async () => {
  answers = ["LOOKUP: 上次修车多少钱？", "TASK: 把地址发给王师傅", "TASK: 把周五取车加到日程"]
  await they("上次修了多少钱？")
  await pass(2_000)
  expect(told("lookup")).toEqual([{ type: "lookup", text: "上次修车多少钱？", other: true }])
  await they("把地址发给我")
  await pass(2_000)
  expect(told("task")).toEqual([])
  await owner("帮我把周五取车加到日程")
  await pass(2_000)
  expect(told("task")).toEqual([{ type: "task", text: "把周五取车加到日程" }])
  expect(asked.at(-1)!.text).toContain("Already passed on to the owner's assistant:\n- 上次修车多少钱？")
})

it("does not take the other person for the owner when the microphone catches them", async () => {
  await they("那就周五下午四点来取车")
  await owner("周五下午四点来取车")
  expect(told("asked")).toEqual([{ type: "asked", text: "那就周五下午四点来取车" }])
})

it("does not believe words that nobody said, and takes nothing in while it is paused", async () => {
  sessions[0]!.hear("谢谢观看")
  await pass(2_000)
  expect(told("asked")).toEqual([])
  watch.pause(true)
  show("/9j/a")
  await they("这句不要听")
  await pass(20_000)
  expect(asked).toHaveLength(0)
})

it("sums up what the other person said", async () => {
  await they("周五下午四点可以取车")
  answers = [JSON.stringify({ confirmed: [{ question: "取车时间", answer: "周五下午四点", quote: "周五下午四点可以取车" }], open: [], owner: [] })]
  watch.close()
  await expect(watch.report()).resolves.toEqual({ confirmed: [{ question: "取车时间", answer: "周五下午四点", quote: "周五下午四点可以取车" }], open: [], owner: [] })
  expect(asked.at(-1)!.system).toContain("only listened")
})

it("has nothing to sum up when nobody was heard, and gives up when it cannot listen", async () => {
  watch.close()
  await expect(watch.report()).resolves.toBeNull()
  const opening = openPhoneWatch(service, model, task, call)
  await pass(0)
  const rejected = expect(opening).rejects.toThrow()
  sessions.at(-1)!.close()
  await rejected
})
