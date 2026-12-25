import type { CallServerMessage } from "@alook/shared/call-live"
import type { CallDecision, CallDecisionRequest } from "@alook/shared/call-model"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { isSmallSound } from "./listening"
import { TalkFlow } from "./talk-flow"

type Ask = { text: string; pictures: string[]; signal: AbortSignal; write: (text: string) => void; finish: () => void }

function setup({ quick = true, voice = true, decide = () => Promise.resolve<CallDecision>("ADD") }: {
  quick?: boolean
  voice?: boolean
  decide?: (request: CallDecisionRequest) => Promise<CallDecision>
} = {}) {
  const sent: CallServerMessage[] = []
  const asks: Ask[] = []
  const speaker = { speak: vi.fn<(id: number, text: string) => void>(), cancel: vi.fn<(after?: number) => void>() }
  const decisions = vi.fn(decide)
  const flow = new TalkFlow({
    language: "zh-CN",
    history: [],
    send: (message) => { sent.push(message) },
    quick: quick ? (text, _history, pictures, signal) => {
      let controller!: ReadableStreamDefaultController<Uint8Array>
      const stream = new ReadableStream<Uint8Array>({ start(value) { controller = value } })
      signal.addEventListener("abort", () => { controller.error(new Error("stopped")) })
      asks.push({ text, pictures, signal, write: (piece) => { controller.enqueue(new TextEncoder().encode(piece)) }, finish: () => { controller.close() } })
      return Promise.resolve(stream)
    } : null,
    decide: decisions,
    voice: voice ? speaker : null,
  })
  const says = () => sent.flatMap((message) => message.type === "say" ? [message.text] : [])
  const answered = () => sent.filter((message) => message.type === "answered")
  return { flow, sent, asks, speaker, decisions, says, answered }
}

const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it("writes while the caller is probably done and speaks once they are", async () => {
  const { flow, asks, says, answered } = setup()
  flow.heard("明天")
  flow.probablyDone("明天天气怎么样")
  asks[0]!.write("应该不错。")
  await settle()
  expect(says()).toEqual([])

  flow.done("明天天气怎么样？")
  await settle()
  expect(asks).toHaveLength(1)
  expect(says()).toEqual(["应该不错。"])
  asks[0]!.finish()
  await settle()
  expect(answered()).toEqual([{ type: "answered", text: "明天天气怎么样？", quick: "应该不错。" }])
})

it("throws a draft away when the caller goes on or ends with other words", async () => {
  const { flow, asks } = setup()
  flow.probablyDone("帮我订")
  flow.goesOn()
  expect(asks[0]!.signal.aborted).toBe(true)
  flow.probablyDone("帮我订周四")
  flow.done("帮我订周五")
  await settle()
  expect(asks.map(({ text }) => text)).toEqual(["帮我订", "帮我订周四", "帮我订周五"])
  expect(asks[1]!.signal.aborted).toBe(true)
  expect(asks[2]!.signal.aborted).toBe(false)
})

it("joins what was said when the caller goes on before hearing an answer", async () => {
  const { flow, asks, sent, answered } = setup()
  flow.done("帮我看看")
  asks[0]!.write("好的。")
  await settle()
  flow.heard("这个零件")
  expect(sent.at(-2)).toEqual({ type: "clear" })
  flow.done("这个零件")
  await settle()
  asks[1]!.finish()
  await settle()
  expect(asks[1]!.text).toBe("帮我看看 这个零件")
  expect(answered()).toEqual([{ type: "answered", text: "帮我看看 这个零件", quick: "" }])
})

it("lets the caller cut in, and remembers only what was heard", async () => {
  const { flow, asks, speaker, answered } = setup()
  flow.done("讲讲历史")
  asks[0]!.write("第一句话。第二句话。")
  asks[0]!.finish()
  await settle()
  const [first] = speaker.speak.mock.calls[0]!
  flow.addSound(first, 48_000)
  flow.receive({ type: "played", id: first, ms: 500 })

  flow.heard("等一下")
  expect(speaker.cancel).toHaveBeenCalledWith(undefined)
  flow.done("等一下，说近代的")
  await settle()
  asks[1]!.finish()
  await settle()
  expect(answered()[1]).toEqual({ type: "answered", text: "等一下，说近代的", quick: "", cut: "第一句话。" })
})

it("does not speak over a caller who cuts in while the answer is still being written", async () => {
  const { flow, asks, says, answered } = setup()
  flow.done("讲讲历史")
  asks[0]!.write("第一句话。")
  await settle()
  flow.receive({ type: "spoken", id: 1 })
  flow.heard("不用了")
  expect(asks[0]!.signal.aborted).toBe(true)
  await settle()
  expect(says()).toEqual(["第一句话。"])
  expect(answered()[0]).toMatchObject({ quick: "第一句话。" })
})

it("ignores small sounds and its own echo while speaking", async () => {
  const { flow, asks, speaker } = setup()
  flow.done("讲讲历史")
  asks[0]!.write("唐朝很繁荣。")
  await settle()
  flow.heard("嗯嗯")
  flow.done("嗯嗯。")
  flow.heard("很繁荣")
  flow.done("唐朝很繁荣")
  expect(speaker.cancel).not.toHaveBeenCalled()
  expect(asks).toHaveLength(1)
  expect(["嗯", "对对", "uh-huh", "OK"].every(isSmallSound)).toBe(true)
  expect(["不对", "对了还有", "好在哪"].some(isSmallSound)).toBe(false)
})

it("speaks only the slow replies that add something", async () => {
  const wanted: CallDecision[] = ["SKIP", "ADD", "EARLIER"]
  const { flow, asks, says, decisions } = setup({ decide: () => Promise.resolve(wanted.shift()!) })
  flow.done("你好")
  flow.receive({ type: "reply", text: "你好！" })
  await settle()
  expect(decisions).not.toHaveBeenCalled()
  asks[0]!.write("你好呀。")
  asks[0]!.finish()
  await settle()
  flow.receive({ type: "reply", text: "文件写好了。" })
  flow.receive({ type: "reply", text: "那个电容是坏的。" })
  await settle()
  expect(says()).toEqual(["你好呀。"])
  flow.receive({ type: "spoken", id: 1 })
  await settle()
  flow.receive({ type: "spoken", id: 2 })
  await settle()
  expect(says()).toEqual(["你好呀。", "文件写好了。", "说回刚才，那个电容是坏的。"])
})

it("corrects after the current sentence instead of finishing a wrong answer", async () => {
  const { flow, asks, says, sent, speaker } = setup({ decide: () => Promise.resolve("CORRECT") })
  flow.done("会议哪天")
  asks[0]!.write(`会议在周三。${"很长的说明".repeat(33)}。`)
  asks[0]!.finish()
  await settle()
  expect(says()).toHaveLength(3)
  flow.receive({ type: "reply", text: "是周四。" })
  await settle()
  expect(sent).toContainEqual({ type: "clear", after: 1 })
  expect(speaker.cancel).toHaveBeenCalledWith(1)
  expect(says().at(-1)).toBe("刚才说得不对，是周四。")
})

it("decides again when the talk moved on meanwhile, and compares the views", async () => {
  const answers: ((decision: CallDecision) => void)[] = []
  const { flow, says, decisions } = setup({ quick: false, decide: () => new Promise((resolve) => { answers.push(resolve) }) })
  flow.receive({ type: "frame", picture: "/9j/then" })
  flow.done("这是什么")
  await settle()
  flow.receive({ type: "reply", text: "这是电容。" })
  flow.receive({ type: "frame", picture: "/9j/now" })
  flow.done("算了，看那个")
  await settle()
  answers[0]!("ADD")
  await settle()
  expect(says()).toEqual([])
  expect(decisions).toHaveBeenCalledTimes(2)
  flow.receive({ type: "frame", picture: "/9j/later" })
  answers[1]!("SKIP")
  await settle()
  flow.receive({ type: "reply", text: "那是电阻。" })
  expect(decisions.mock.calls[2]![0].pictures).toEqual({ then: "/9j/now", now: "/9j/later" })
})

it("brings up a reply again that was cut off before a word of it was heard, unless the caller pressed stop", async () => {
  const { flow, says } = setup({ quick: false })
  flow.done("查一下")
  await settle()
  flow.receive({ type: "reply", text: "查到了三条。" })
  await settle()
  flow.heard("另外")
  flow.done("另外再查一个")
  await settle()
  expect(says()).toEqual(["查到了三条。", "查到了三条。"])
  flow.receive({ type: "interrupt" })
  await settle()
  expect(says()).toHaveLength(2)
})

it("lets the phone read when there is no voice service or it fails", async () => {
  const device = setup({ quick: false, voice: false })
  device.flow.receive({ type: "say", text: "你好" })
  await settle()
  device.flow.receive({ type: "reply", text: "你好！" })
  await settle()
  expect(device.sent.at(-1)).toMatchObject({ type: "say", device: true })

  const { flow, sent } = setup({ quick: false })
  flow.receive({ type: "say", text: "你好" })
  await settle()
  flow.receive({ type: "reply", text: "你好！" })
  await settle()
  flow.voiceFailed([1])
  expect(sent.at(-1)).toEqual({ type: "say", id: 1, text: "你好！", device: true })
  expect(flow.duplex).toBe(false)
})
