import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CallSession } from "./call-session"
import type { CallSpeech, CallSpeechEvents } from "./call-speech"

type Quick = NonNullable<ConstructorParameters<typeof CallSession>[0]["quick"]>

function setup(quick?: Quick) {
  let events!: CallSpeechEvents
  let finish: () => void = () => {}
  const log: string[] = []
  const speech: CallSpeech = {
    listen: () => { log.push("listen") },
    pause: () => { log.push("pause") },
    speak: (text) => new Promise((resolve) => { log.push(`speak ${text}`); finish = resolve }),
    hush: () => { log.push("hush"); finish() },
    end: () => { log.push("end") },
  }
  const send = vi.fn<(text: string, quick: string) => Promise<boolean>>().mockResolvedValue(true)
  const call = new CallSession({
    language: "zh-CN", codeNotice: "", send, quick,
    createSpeech: (next) => { events = next; return speech },
  })
  events.onListening()
  const settle = () => vi.advanceTimersByTimeAsync(0)
  return { call, events, log, send, finishSpeaking: async () => { await settle(); finish(); await settle() } }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe("CallSession", () => {
  it("stops a silent recognizer, ignores late speech, and lets the user retry", async () => {
    const { call, events, log, send } = setup()
    events.onError("network")
    call.retryListening()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(log.at(-1)).toBe("pause")
    events.onListening()
    events.onFinal("迟到")
    await vi.advanceTimersByTimeAsync(2_000)
    expect(send).not.toHaveBeenCalled()
    expect(call.getState()).toMatchObject({ phase: "typing", error: "unavailable" })
    call.retryListening()
    events.onListening()
    await vi.advanceTimersByTimeAsync(16_000)
    expect(call.getState()).toMatchObject({ phase: "listening", error: null })
    call.end()
  })

  it("joins phrases said close together and sends them once after a pause", async () => {
    const { call, events, send } = setup()
    events.onPartial("帮我")
    events.onFinal("帮我看下日志")
    await vi.advanceTimersByTimeAsync(800)
    events.onFinal("然后修掉")
    expect(send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_200)
    expect(send.mock.calls).toEqual([["帮我看下日志 然后修掉", ""]])
    expect(call.getState()).toMatchObject({ waiting: true, said: "帮我看下日志 然后修掉", hearing: "" })
    call.end()
  })

  it("stops listening while a reply is read and listens again afterwards", async () => {
    const { call, events, log, finishSpeaking } = setup()
    log.length = 0
    call.receive([{ id: "1", text: "好的" }])
    call.receive([{ id: "1", text: "好的" }])
    expect(call.getState()).toMatchObject({ phase: "speaking", waiting: false, direct: true, lines: [{ by: "voice", text: "好的" }] })
    events.onFinal("好的")
    await finishSpeaking()
    expect(log).toEqual(["pause", "speak 好的", "listen"])
    expect(call.getState().hearing).toBe("")
    call.end()
  })

  it("lets the person finish a sentence before reading a reply", async () => {
    const { call, events, log, send } = setup()
    log.length = 0
    events.onFinal("还有")
    call.receive([{ id: "1", text: "回复" }])
    expect(log).toEqual([])
    await vi.advanceTimersByTimeAsync(1_200)
    expect(send).toHaveBeenCalledWith("还有", "")
    expect(log).toEqual(["pause", "speak 回复"])
    call.end()
  })

  it("drops the rest of the replies when interrupted", async () => {
    const { call, log } = setup()
    call.receive([{ id: "1", text: "一" }, { id: "2", text: "二" }])
    log.length = 0
    call.interrupt()
    await vi.advanceTimersByTimeAsync(0)
    expect(log).toEqual(["hush", "listen"])
    call.end()
  })

  it("keeps the call usable by typing when speech recognition fails", async () => {
    const { call, events, log, send, finishSpeaking } = setup()
    events.onError("unavailable")
    expect(call.getState()).toMatchObject({ phase: "typing", error: "unavailable" })
    call.say(" 你好 ")
    expect(send).toHaveBeenCalledWith("你好", "")
    log.length = 0
    call.receive([{ id: "1", text: "在" }])
    await finishSpeaking()
    expect(log).toEqual(["pause", "speak 在"])
    expect(call.getState().phase).toBe("typing")
    call.retryListening()
    expect(log.at(-1)).toBe("listen")
    call.end()
  })

  it("does not hear anything while muted and reports a message that was not sent", async () => {
    const { call, events, send } = setup()
    call.setMuted(true)
    events.onFinal("不要发")
    await vi.advanceTimersByTimeAsync(3_000)
    expect(send).not.toHaveBeenCalled()
    send.mockResolvedValueOnce(false)
    call.say("发这句")
    await vi.advanceTimersByTimeAsync(0)
    expect(call.getState()).toMatchObject({ sendFailed: true, waiting: false })
    call.end()
  })

  it("picks up a reply after the phone app returns to the screen", async () => {
    const { call, events, log } = setup()
    events.onStopped()
    log.length = 0
    call.receive([{ id: "1", text: "完成了" }])
    expect(log).toEqual([])
    call.resume()
    await vi.advanceTimersByTimeAsync(0)
    expect(log).toEqual(["pause", "speak 完成了"])
    call.end()
  })

  it("does not send half a sentence when the call ends", async () => {
    const { call, events, log, send } = setup()
    events.onPartial("算了")
    call.end()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(send).not.toHaveBeenCalled()
    expect(log.at(-1)).toBe("end")
  })
})

/** A quick model whose answers the test writes piece by piece. */
function quickModel() {
  const turns: { text: string; history: unknown[]; signal: AbortSignal; write: (piece: string) => Promise<void>; finish: () => Promise<void> }[] = []
  const settle = () => vi.advanceTimersByTimeAsync(0)
  const quick: Quick = (text, history, signal) => {
    let controller!: ReadableStreamDefaultController<string>
    const stream = new ReadableStream<string>({ start(next) { controller = next } })
    signal.addEventListener("abort", () => controller.error(new DOMException("stopped", "AbortError")))
    turns.push({
      text, history, signal,
      write: async (piece) => { controller.enqueue(piece); await settle() },
      finish: async () => { controller.close(); await settle() },
    })
    return stream as unknown as AsyncIterable<string>
  }
  return { quick, turns }
}

describe("CallSession with quick answers", () => {
  it("reads the quick answer while it is written, then lets the bot correct it", async () => {
    const { quick, turns } = quickModel()
    const { call, events, log, send, finishSpeaking } = setup(quick)
    events.onFinal("这是什么螺丝")
    await vi.advanceTimersByTimeAsync(700)
    log.length = 0
    await turns[0]!.write("看着像 M4 的，")
    expect(log).toEqual(["pause", "speak 看着像 M4 的，"])
    expect(send).not.toHaveBeenCalled()
    await turns[0]!.write("我再确认一下。")
    await turns[0]!.finish()
    expect(send.mock.calls).toEqual([["这是什么螺丝", "看着像 M4 的，我再确认一下。"]])
    await finishSpeaking()
    call.receive([{ id: "1", text: "等等，刚才说得不对，是 M5。" }])
    await finishSpeaking()
    await finishSpeaking()
    expect(log.slice(2)).toEqual(["speak 我再确认一下。", "speak 等等，刚才说得不对，是 M5。", "listen"])
    expect(call.getState()).toMatchObject({ waiting: false, lines: [{ by: "caller" }, { by: "voice", text: "看着像 M4 的，我再确认一下。" }, { by: "voice", text: "等等，刚才说得不对，是 M5。" }] })

    events.onFinal("那买哪个")
    await vi.advanceTimersByTimeAsync(700)
    expect(turns[1]!.history).toEqual([
      { role: "user", text: "这是什么螺丝" },
      { role: "assistant", text: "看着像 M4 的，我再确认一下。" },
      { role: "assistant", text: "等等，刚才说得不对，是 M5。" },
    ])
    call.end()
  })

  it("takes an unheard answer back when the person goes on talking", async () => {
    const { quick, turns } = quickModel()
    const { call, events, log, send } = setup(quick)
    events.onFinal("帮我看看这个")
    await vi.advanceTimersByTimeAsync(700)
    events.onPartial("红色的")
    expect(turns[0]!.signal.aborted).toBe(true)
    events.onFinal("红色的那个")
    await vi.advanceTimersByTimeAsync(700)
    expect(turns[1]!.text).toBe("帮我看看这个 红色的那个")
    await turns[1]!.write("好的。")
    await turns[1]!.finish()
    expect(send.mock.calls).toEqual([["帮我看看这个 红色的那个", "好的。"]])
    expect(call.getState().lines.map(({ text }) => text)).toEqual(["帮我看看这个 红色的那个", "好的。"])
    expect(log.filter((line) => line.startsWith("speak"))).toEqual(["speak 好的。"])
    call.end()
  })

  it("tells the bot only what was heard when interrupted", async () => {
    const { quick, turns } = quickModel()
    const { call, log, send } = setup(quick)
    call.say("讲讲这个")
    await turns[0]!.write("第一句。")
    await turns[0]!.write("第二句。")
    call.interrupt()
    await vi.advanceTimersByTimeAsync(0)
    expect(send.mock.calls).toEqual([["讲讲这个", "第一句。"]])
    expect(log.filter((line) => line.startsWith("speak"))).toEqual(["speak 第一句。"])
    expect(log.at(-1)).toBe("listen")
    call.end()
  })

  it("leaves it to the bot when the quick model stays silent, and then waits longer for pauses", async () => {
    const { quick, turns } = quickModel()
    const { call, events, send } = setup(quick)
    events.onFinal("在吗")
    await vi.advanceTimersByTimeAsync(700 + 5_000)
    expect(turns[0]!.signal.aborted).toBe(true)
    expect(send.mock.calls).toEqual([["在吗", ""]])
    expect(call.getState()).toMatchObject({ waiting: true, quick: "" })
    events.onFinal("第二句")
    await vi.advanceTimersByTimeAsync(700)
    expect(turns).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(500)
    expect(turns).toHaveLength(2)
    call.end()
  })

  it("still sends what was said when the call ends or the next message comes first", async () => {
    const { quick, turns } = quickModel()
    const { call, send } = setup(quick)
    call.say("去改一下")
    call.say("再跑测试")
    await vi.advanceTimersByTimeAsync(0)
    expect(send.mock.calls).toEqual([["去改一下", ""]])
    await turns[1]!.write("好")
    call.end()
    await vi.advanceTimersByTimeAsync(0)
    expect(send.mock.calls[1]).toEqual(["再跑测试", "好"])
  })
})
