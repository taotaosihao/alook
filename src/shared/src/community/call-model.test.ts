import { afterEach, expect, it, vi } from "vitest"
import { decideReply, getQuickModel, solveQuestion, streamQuickAnswer } from "./call-model"

const env = { CALL_QUICK_BASE_URL: "https://model.test/v1/", CALL_QUICK_API_KEY: "key", CALL_QUICK_MODEL: "fast", CALL_QUICK_OPTIONS: '{"reasoning_effort":"none","model":"other"}' }
const request = { botUserId: "bot", text: "What is this?", history: [{ role: "user" as const, text: "Hi" }], pictures: ["/9j/AAAA"] }

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

function events(...pieces: string[]) {
  const bytes = new TextEncoder().encode(pieces.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\r\n\r\n`).join("") + "data: [DONE]\n\n")
  // Splits in the middle of lines and characters, as a network does.
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let index = 0; index < bytes.length; index += 7) controller.enqueue(bytes.slice(index, index + 7))
      controller.close()
    },
  })
}

it("is off until address, key and model are all set", () => {
  expect(getQuickModel({ ...env, CALL_QUICK_API_KEY: "" })).toBeNull()
  expect(getQuickModel(env)).toMatchObject({ url: "https://model.test/v1/chat/completions", model: "fast" })
})

it("asks with the talk so far and the pictures, and returns only the text", async () => {
  const fetchModel = vi.fn<typeof fetch>().mockResolvedValue(new Response(events("像一颗", "螺丝。")))
  vi.stubGlobal("fetch", fetchModel)
  const answer = await streamQuickAnswer(getQuickModel(env)!, "Coder", request)
  await expect(new Response(answer).text()).resolves.toBe("像一颗螺丝。")
  const [url, init] = fetchModel.mock.calls[0]!
  expect(url).toBe("https://model.test/v1/chat/completions")
  expect(new Headers(init!.headers).get("Authorization")).toBe("Bearer key")
  const body = JSON.parse(String(init!.body)) as { messages: { role: string; content: unknown }[] }
  expect(body).toMatchObject({ model: "fast", stream: true, reasoning_effort: "none" })
  expect(body.messages.slice(1)).toEqual([
    { role: "user", content: "Hi" },
    { role: "user", content: [
      { type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/AAAA" } },
      { type: "text", text: "What is this?" },
    ] },
  ])
})

it("cuts a rambling answer off", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(events("a".repeat(500), "b".repeat(500), "c"))))
  const answer = await streamQuickAnswer(getQuickModel(env)!, "Coder", request)
  await expect(new Response(answer).text()).resolves.toBe("a".repeat(500) + "b".repeat(100))
})

it("gives up on a model that does not start in time, and reports one that fails", async () => {
  vi.useFakeTimers()
  vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
    init.signal!.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError")))
  })))
  const slow = streamQuickAnswer(getQuickModel(env)!, "Coder", request)
  await vi.advanceTimersByTimeAsync(6_000)
  await expect(slow).resolves.toBeNull()
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("bad key", { status: 401 })))
  await expect(streamQuickAnswer(getQuickModel(env)!, "Coder", request)).rejects.toThrow("401")
})

it("stops asking when the caller goes on talking", async () => {
  vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
    init.signal!.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError")))
  })))
  const stop = new AbortController()
  const answer = streamQuickAnswer(getQuickModel(env)!, "Coder", request, stop.signal)
  stop.abort()
  await expect(answer).rejects.toThrow("stopped")
})

it("decides about a slow result, and speaks it when the model cannot say", async () => {
  const fetchModel = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(events("cor", "rect.")))
  vi.stubGlobal("fetch", fetchModel)
  const slow = { history: [{ role: "assistant" as const, text: "Wednesday." }], reply: "It is Thursday.", pictures: { then: "/9j/AAAA", now: "/9j/BBBB" } }
  await expect(decideReply(getQuickModel(env)!, slow)).resolves.toBe("CORRECT")
  const { messages } = JSON.parse(String(fetchModel.mock.calls[0]![1]!.body)) as { messages: { content: { type: string }[] }[] }
  expect(messages[1]!.content.map(({ type }) => type)).toEqual(["image_url", "image_url", "text"])

  fetchModel.mockResolvedValueOnce(new Response(events("I would say so")))
  await expect(decideReply(getQuickModel(env)!, slow)).resolves.toBe("ADD")
  fetchModel.mockRejectedValueOnce(new Error("offline"))
  await expect(decideReply(getQuickModel(env)!, slow)).resolves.toBe("ADD")
})

it("does not follow a redirect with the key", async () => {
  const fetchModel = vi.fn((_url: string, _init: RequestInit) => Promise.resolve(new Response(null, { status: 302, headers: { Location: "https://elsewhere.test" } })))
  vi.stubGlobal("fetch", fetchModel)
  const model = getQuickModel({ CALL_QUICK_BASE_URL: "https://model.test/v1", CALL_QUICK_API_KEY: "key", CALL_QUICK_MODEL: "fast" })!
  await expect(streamQuickAnswer(model, "Coder", { text: "Hi", history: [], pictures: [] })).rejects.toThrow("302")
  expect(fetchModel).toHaveBeenCalledOnce()
  expect(fetchModel.mock.calls[0]![1].redirect).toBe("manual")
})

it("answers a question from the live model, or leaves it to the bot", async () => {
  const fetchModel = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(events("水在", "100度沸腾。")))
  vi.stubGlobal("fetch", fetchModel)
  const model = getQuickModel(env)!
  const question = { words: "它几度开", task: "水几度沸腾", history: [{ role: "user" as const, text: "说说水" }], pictures: [] }
  await expect(solveQuestion(model, "Coder", question)).resolves.toBe("水在100度沸腾。")
  const { messages } = JSON.parse(String(fetchModel.mock.calls[0]![1]!.body)) as { messages: { content: string }[] }
  expect(messages[1]!.content).toBe("说说水")
  expect(messages[2]!.content).toContain("它几度开")
  expect(messages[2]!.content).toContain("水几度沸腾")

  for (const reply of ["HANDOFF", "我查一下。HANDOFF", " "]) {
    fetchModel.mockResolvedValueOnce(new Response(events(reply)))
    await expect(solveQuestion(model, "Coder", question)).resolves.toBeNull()
  }
  fetchModel.mockResolvedValueOnce(new Response("bad key", { status: 401 }))
  await expect(solveQuestion(model, "Coder", question)).resolves.toBeNull()
})
