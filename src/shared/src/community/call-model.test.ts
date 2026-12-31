import { afterEach, expect, it, vi } from "vitest"
import { decidePhoneTurn, decideReply, getDecisionModel, getQuickModel, judgePhoneWords, reportPhoneCall, solveQuestion, streamQuickAnswer } from "./call-model"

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

const phoneCall = { goal: "Ask for the opening hours", facts: "" }

it("reads what to say next on a phone call and who goes on", async () => {
  const turn = async (answer: string) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(events(answer))))
    return decidePhoneTurn(getQuickModel(env)!, phoneCall, { language: "en-US", history: [], moment: { by: "user", words: "Nine to five" } })
  }
  await expect(turn("TALK Nine to five, right?")).resolves.toEqual({ state: "talk", say: "Nine to five, right?" })
  await expect(turn("DONE\nThank you, goodbye.")).resolves.toEqual({ state: "done", say: "Thank you, goodbye." })
  await expect(turn("OWNER：请稍等。")).resolves.toEqual({ state: "owner", say: "请稍等。" })
  await expect(turn("And on Sunday?")).resolves.toEqual({ state: "talk", say: "And on Sunday?" })
  await expect(turn("**OWNER**\n请稍等。")).resolves.toEqual({ state: "owner", say: "请稍等。" })
  await expect(turn("[DONE] 再见")).resolves.toEqual({ state: "done", say: "再见" })
  await expect(turn("您好，请问几点关门？")).resolves.toEqual({ state: "talk", say: "您好，请问几点关门？" })
  await expect(turn("Talking to the owner is better.")).resolves.toEqual({ state: "talk", say: "Talking to the owner is better." })
  await expect(turn("DONE")).resolves.toEqual({ state: "done", say: "" })
  await expect(turn("TALK")).resolves.toBeNull()
  await expect(turn("WAIT\n(they are talking)")).resolves.toEqual({ state: "wait", say: "" })
  await expect(turn("LOOKUP Is the owner free on Thursday?")).resolves.toEqual({ state: "lookup", say: "Is the owner free on Thursday?" })
  await expect(turn("TASK Send them the address")).resolves.toEqual({ state: "wait", say: "" })
  await expect(turn("Wait, is that on Sunday too?")).resolves.toEqual({ state: "talk", say: "Wait, is that on Sunday too?" })
  await expect(turn("MORE")).resolves.toEqual({ state: "more", say: "" })
  await expect(turn("GO")).resolves.toEqual({ state: "wait", say: "" })
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 500 })))
  await expect(decidePhoneTurn(getQuickModel(env)!, phoneCall, { language: "en-US", history: [], moment: "start" })).resolves.toBeNull()
})

it("lets only the owner have something done, and only what was really said look something up", async () => {
  const ask = async (answer: string, by: "user" | "owner", extra: { looking?: string; handedOver?: string[]; doubtful?: true } = {}) => {
    const fetchModel = vi.fn<typeof fetch>().mockResolvedValue(new Response(events(answer)))
    vi.stubGlobal("fetch", fetchModel)
    const { doubtful, ...rest } = extra
    const during = doubtful && { line: "Is four fine?", said: "Is four fine?", ended: true as const, doubtful }
    const turn = await decidePhoneTurn(getQuickModel(env)!, phoneCall, { language: "en-US", history: [], moment: { by, words: "The address, please", during }, ...rest })
    const [rules, question] = (JSON.parse(String(fetchModel.mock.calls[0]![1]!.body)) as { messages: { content: string }[] }).messages
    return { state: turn?.state, rules: rules!.content, question: question!.content }
  }
  const task = await ask("TASK Send the address to Mr. Wang", "owner", { handedOver: ["Add Thursday"] })
  expect(task.state).toBe("task")
  expect(task.rules).toContain("TASK: only when the owner asks")
  expect(task.question).toContain("Write one down again only when the owner asks for it once more:\nAdd Thursday")
  const old = await ask("TASK Send the address to Mr. Wang", "owner")
  expect(old.state).toBe("wait")
  expect(old.rules).toContain("Nothing can be sent")
  const other = await ask("TASK Send the address to Mr. Wang", "user", { handedOver: [] })
  expect(other.state).toBe("wait")
  expect(other.rules).not.toContain("TASK:")
  expect(other.rules).toContain("Never look up passwords")
  expect((await ask("LOOKUP Which year is it?", "user", { looking: "The price" })).state).toBe("wait")
  expect((await ask("LOOKUP Which year is it?", "owner", { looking: "The price" })).state).toBe("lookup")
  expect((await ask("LOOKUP Which year is it?", "user", { doubtful: true })).state).toBe("wait")
})

it("has a decision model only when one is set up", () => {
  const decision = { CALL_DECISION_URL: "https://decide.test/v1/systemone", CALL_DECISION_API_KEY: "own", CALL_DECISION_MODEL: "jev" }
  expect(getDecisionModel(env)).toBeNull()
  expect(getDecisionModel({ ...env, ...decision, CALL_DECISION_API_KEY: "" })).toBeNull()
  expect(getDecisionModel({ ...env, ...decision })).toEqual({ url: "https://decide.test/v1/systemone", key: "own", model: "jev" })
})

it("lets the decision model choose what words on the phone mean", async () => {
  const model = { url: "https://decide.test/v1/systemone", key: "own", model: "jev" }
  const history = Array.from({ length: 20 }, (_, i) => ({ role: "user" as const, text: `Sentence ${i}.` }))
  const judge = async (answer: unknown, during?: { line: string; said: string; ended?: true }, status = 200) => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ model: "jev", answers: { meaning: answer }, usage: { input_tokens: 300, output_tokens: 0 } }, { status }))
    vi.stubGlobal("fetch", fetch)
    const meant = await judgePhoneWords(model, { goal: "Ask when they close", history, moment: { by: "user", words: "Right", during } })
    const [url, init] = fetch.mock.calls[0]!
    return { meant, url, init, body: JSON.parse(String(init.body)) }
  }
  const choice = (name: string, probability = 0.9) => ({ type: "choice", choice: name, confidence: 0.8, probabilities: { [name]: probability } })
  const line = { line: "When do you close?", said: "When" }

  const { meant, url, init, body } = await judge(choice("no_interruption"), line)
  expect(meant).toEqual({ meaning: "go", probability: 0.9 })
  expect(url).toBe(model.url)
  expect(init.headers.Authorization).toBe("Bearer own")
  expect(body).toMatchObject({
    model: "jev",
    state: { task: "Ask when they close", assistant_line: { text: "When do you close?", spoken_so_far: "When" }, latest: { speaker: "Other person", words: "Right" } },
    questions: { meaning: { type: "choice" } },
  })
  expect(body.state.call).toHaveLength(8)
  expect(body.state.call[0]).toEqual({ speaker: "Other person", words: "Sentence 12." })
  expect(Object.keys(body.questions.meaning.criteria)).toEqual(["needs_reply", "needs_time", "still_speaking", "no_interruption"])

  // Once the line has ended there is nothing to go on with.
  const ended = await judge(choice("no_interruption"), { ...line, ended: true })
  expect(ended.meant).toBeNull()
  expect(Object.keys(ended.body.questions.meaning.criteria)).toEqual(["needs_reply", "needs_time", "still_speaking"])
  expect((await judge(choice("needs_reply"))).meant).toEqual({ meaning: "answer", probability: 0.9 })
  expect((await judge(choice("needs_time", 0.4))).meant).toEqual({ meaning: "wait", probability: 0.4 })
  expect((await judge(choice("still_speaking"))).meant).toEqual({ meaning: "more", probability: 0.9 })
  expect((await judge(choice("something_else"))).meant).toBeNull()
  expect((await judge({ type: "refusal" })).meant).toBeNull()
  expect((await judge(choice("needs_reply"), undefined, 429)).meant).toBeNull()
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("away")))
  await expect(judgePhoneWords(model, { goal: "x", history: [], moment: { by: "user", words: "Right" } })).resolves.toBeNull()
})

it("may finish its line only while it is in one", async () => {
  async function during(more: { ended?: true; doubtful?: true }) {
    const fetch = vi.fn().mockResolvedValue(new Response(events("GO")))
    vi.stubGlobal("fetch", fetch)
    const turn = await decidePhoneTurn(getQuickModel(env)!, phoneCall, { language: "en-US", history: [], moment: { by: "user", words: "Close the door, Tom", during: { line: "Are you open on Sunday?", said: "Are you", ...more } } })
    const [system, user] = (JSON.parse(String(fetch.mock.calls[0]![1].body)) as { messages: { content: string }[] }).messages
    return { state: turn?.state, offered: system!.content.includes("GO: "), user: user!.content }
  }
  await expect(during({})).resolves.toEqual({ state: "go", offered: true, user: expect.stringContaining('They have heard about this much of it: "Are you".\nMeanwhile the other person says: Close the door, Tom') })
  await expect(during({ ended: true })).resolves.toEqual({ state: "wait", offered: false, user: expect.stringContaining("Nobody has said anything since.") })
  await expect(during({ ended: true, doubtful: true })).resolves.toEqual({ state: "wait", offered: false, user: expect.stringContaining("Write WAIT when it may be the assistant's own line") })
})

it("keeps a long phone report whole, and says so when it cannot be read", async () => {
  const report = { confirmed: Array.from({ length: 10 }, (_, i) => ({ question: `Question ${i} ${"x".repeat(80)}`, answer: "Nine", quote: "We open from nine." })), open: [], owner: [] }
  const turns = [{ role: "user" as const, text: "We open from nine." }]
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(events(JSON.stringify(report)))))
  await expect(reportPhoneCall(getQuickModel(env)!, phoneCall, { language: "en-US", turns })).resolves.toEqual(report)
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(events("I cannot do that."))))
  await expect(reportPhoneCall(getQuickModel(env)!, phoneCall, { language: "en-US", turns })).resolves.toBeNull()
})

it.each([
  ["可以", "不可以", false],
  ["四点", "不是四点，五点", false],
  ["四点半", "不，四点半", true],
  ["可以", "不可以？哦，可以", true],
  ["I can", "I can't do that", false],
  ["no", "I know", false],
  ["possible", "that is not possible", false],
  ["Four is fine", "No, four is fine", true],
  ["下午4点", "下午四点可以", true],
  ["四十五块", "一共45块", true],
  ["１６点", "16点关门", true],
  ["", "好", false],
])("takes %s as said in %s: %s", async (quote, text, said) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(events(JSON.stringify({ confirmed: [{ question: "Q", answer: "A", quote }], open: [], owner: [] })))))
  await expect(reportPhoneCall(getQuickModel(env)!, phoneCall, { language: "zh-CN", turns: [{ role: "user", text }] }))
    .resolves.toEqual(said ? { confirmed: [{ question: "Q", answer: "A", quote: text }], open: [], owner: [] } : { confirmed: [], open: ["Q"], owner: [] })
})

it("keeps the rest of a report when single entries are odd, and joins an answer that came in two pieces", async () => {
  const written = { confirmed: [{ question: "Until when", answer: "Five", quote: "until five on Friday" }, { question: "Sunday", answer: "Closed", quote: "" }, null], open: ["", ...Array.from({ length: 12 }, (_, i) => `Open ${i}`)], owner: null }
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(events(JSON.stringify(written)))))
  const report = await reportPhoneCall(getQuickModel(env)!, phoneCall, { language: "en-US", turns: [{ role: "user", text: "Until five" }, { role: "user", text: "on Friday." }] })
  expect(report?.confirmed).toEqual([{ question: "Until when", answer: "Five", quote: "until five on Friday" }])
  expect(report?.open).toHaveLength(11)
  expect(report?.open.at(-1)).toBe("Sunday")
  expect(report?.owner).toEqual([])
})

it("binds the AI to the owner's standing wishes, and tells it what was said before it spoke", async () => {
  const fetchModel = vi.fn<typeof fetch>().mockImplementation(async () => new Response(events("TALK Hello")))
  vi.stubGlobal("fetch", fetchModel)
  const asked = async (more: object) => {
    await decidePhoneTurn(getQuickModel(env)!, { ...phoneCall, ...more }, { language: "en-US", history: [], moment: "start" })
    return String(fetchModel.mock.calls.at(-1)![1]!.body)
  }
  const plain = await asked({})
  expect(plain).not.toContain("owner_rules")
  expect(plain).not.toContain("said_before")
  const full = await asked({ rules: "Ask me above 100 euros", earlier: "Them: Friday is fine" })
  expect(full).toContain("Ask me above 100 euros")
  expect(full).toContain("Them: Friday is fine")
})
