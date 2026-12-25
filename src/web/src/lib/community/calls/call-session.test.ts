import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CallSession } from "./call-session"
import type { CallSpeech, CallSpeechEvents } from "./call-speech"

function setup() {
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
  const send = vi.fn<(text: string) => Promise<boolean>>().mockResolvedValue(true)
  const call = new CallSession({
    language: "zh-CN", codeNotice: "", send,
    createSpeech: (next) => { events = next; return speech },
  })
  events.onListening()
  const settle = () => vi.advanceTimersByTimeAsync(0)
  return { call, events, log, send, finishSpeaking: async () => { finish(); await settle() } }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe("CallSession", () => {
  it("joins phrases said close together and sends them once after a pause", async () => {
    const { call, events, send } = setup()
    events.onPartial("帮我")
    events.onFinal("帮我看下日志")
    await vi.advanceTimersByTimeAsync(800)
    events.onFinal("然后修掉")
    expect(send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_200)
    expect(send.mock.calls).toEqual([["帮我看下日志 然后修掉"]])
    expect(call.getState()).toMatchObject({ waiting: true, said: "帮我看下日志 然后修掉", hearing: "" })
    call.end()
  })

  it("stops listening while a reply is read and listens again afterwards", async () => {
    const { call, events, log, finishSpeaking } = setup()
    log.length = 0
    call.receive([{ id: "1", text: "好的" }])
    call.receive([{ id: "1", text: "好的" }])
    expect(call.getState()).toMatchObject({ phase: "speaking", waiting: false, reply: "好的" })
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
    expect(send).toHaveBeenCalledWith("还有")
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
    expect(send).toHaveBeenCalledWith("你好")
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
