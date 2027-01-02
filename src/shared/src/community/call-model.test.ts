import { afterEach, expect, it, vi } from "vitest"
import { decidePhoneTurn, decideReply, getDecisionModel, getQuickModel, getSearch, judgePhoneWords, reportPhoneCall, solveQuestion, streamQuickAnswer, endsInPromise } from "./call-model"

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
  const fetchModel = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(events("SAY 水在", "100度沸腾。")))
  vi.stubGlobal("fetch", fetchModel)
  const model = getQuickModel(env)!
  const bots = [{ id: "a", name: "Coder" }, { id: "b", name: "小林" }, { id: "c", name: "小林二号" }]
  const question = { words: "它几度开", task: "水几度沸腾", history: [{ role: "user" as const, text: "说说水" }], pictures: [], bots, open: [] }
  await expect(solveQuestion(model, question)).resolves.toEqual({ act: "answer", text: "水在100度沸腾。" })
  const { messages } = JSON.parse(String(fetchModel.mock.calls[0]![1]!.body)) as { messages: { content: string }[] }
  expect(messages).toHaveLength(2)
  expect(messages[1]!.content).toMatch(/主人：说说水[^]*“它几度开”[^]*水几度沸腾/)

  expect(messages[0]!.content).not.toContain("<memory>")
  fetchModel.mockResolvedValueOnce(new Response(events("SAY 小林。")))
  await solveQuestion(model, { ...question, memory: "叫我小林" })
  expect((JSON.parse(String(fetchModel.mock.calls[1]![1]!.body)) as typeof JSON & { messages: { content: string }[] }).messages[0]!.content).toContain("<memory>\n叫我小林\n</memory>")

  const solved = async (reply: string, open: Parameters<typeof solveQuestion>[1]["open"] = [], words = question.words, offered?: string) => {
    fetchModel.mockResolvedValueOnce(new Response(events(reply)))
    return solveQuestion(model, { ...question, words, open, offered })
  }
  const prompt = () => (JSON.parse(String(fetchModel.mock.lastCall![1]!.body)) as { messages: { content: string }[] }).messages.map(({ content }) => content).join("\n")
  for (const reply of ["PASS", "PASS.", " ", "SAY", "SAY 抱歉，我查不到这个。", "SAY 我不知道网站是不是挂了。", "SAY 画面里的演员我无法直接识别。", "SAY 好的，我马上处理。", "SAY 我会帮你查一下。", "SAY 好的，正在帮您联系老张。", "SAY 已经帮你订好了。", "SAY 稍等，我这就去查。", "SAY OK, I’ll check.", "抱歉，我查不到这个。", "我没办法联网。", "好，定好了。", "SAME"]) expect(await solved(reply)).toEqual({ act: "pass" })
  expect(await solved("PASS 小林二号", [], "叫小林二号看看")).toEqual({ act: "pass", bot: bots[2] })
  // A name that was misheard still counts, but the model does not pick a bot that nobody mentioned.
  expect(await solved("PASS: 小林", [], "这个交给小琳")).toEqual({ act: "pass", bot: bots[1] })
  expect(await solved("PASS 小林")).toEqual({ act: "pass" })
  expect(await solved("SAY 一百度。")).toEqual({ act: "answer", text: "一百度。" })
  for (const text of ["他正在写字。", "我可以帮你查天气、整理笔记。", "没有这个助手，请问让谁去查？", "作业已经写完了。"]) expect(await solved(`SAY ${text}`)).toEqual({ act: "answer", text })
  expect(await solved("SILENT")).toEqual({ act: "silent" })
  expect(await solved("WATCH 红色的杯子出现")).toEqual({ act: "watch", what: "红色的杯子出现" })
  expect(await solved("WATCH")).toEqual({ act: "watch", what: "" })
  const open = [{ id: "t1", text: "查节目", bot: "b", seconds: 12.4 }, { id: "t2", text: "改标题", bot: "a", seconds: 3 }]
  expect(await solved("SAME", open)).toEqual({ act: "same" })
  expect((JSON.parse(String(fetchModel.mock.lastCall![1]!.body)) as { messages: { content: string }[] }).messages[0]!.content).toContain("1. 小林，已经 12 秒：查节目")
  expect(String(fetchModel.mock.lastCall![1]!.body)).toContain("助手正在办：1. 查节目；2. 改标题。")
  expect(prompt()).not.toContain("MOVE")
  const stuck = [{ ...open[0]!, stage: "waiting" as const }, { ...open[1]!, stage: "begun" as const }]
  expect(await solved("MOVE 小林二号", stuck, "换小林二号吧", "t1")).toEqual({ act: "move", bot: bots[2] })
  expect(prompt()).toContain("1. 小林，已经 12 秒，还没开始：查节目\n2. Coder，已经 3 秒，正在做：改标题")
  expect(prompt()).toMatch(/“查节目”要不要换一个助手做/)
  expect(await solved("MOVE", stuck, "好，换吧", "t1")).toEqual({ act: "move" })
  expect(await solved("MOVE", stuck, "好，换吧")).toEqual({ act: "pass" })
  expect(await solved("DROP 2", open)).toEqual({ act: "drop", tasks: ["t2"] })
  expect(await solved("DROP 1 2", open)).toEqual({ act: "drop", tasks: ["t1", "t2"] })
  expect(await solved("DROP", open, "都别弄了")).toEqual({ act: "drop", tasks: ["t1", "t2"] })
  // It did not say which one, so nothing is dropped and the caller is asked.
  expect(await solved("DROP", open, "先别改")).toEqual({ act: "drop", tasks: [] })
  expect(await solved("DROP", open.slice(0, 1), "先别改")).toEqual({ act: "drop", tasks: ["t1"] })
  expect(await solved("DROP")).toEqual({ act: "silent" })
  fetchModel.mockResolvedValueOnce(new Response("bad key", { status: 401 }))
  await expect(solveQuestion(model, question)).resolves.toEqual({ act: "pass" })
  // The provider did not let it look at the picture.
  fetchModel.mockResolvedValueOnce(new Response("{}", { status: 400 }))
  await expect(solveQuestion(model, { ...question, pictures: ["A"] })).resolves.toEqual({ act: "pass", unseen: true })
  fetchModel.mockResolvedValueOnce(new Response("{}", { status: 400 }))
  await expect(solveQuestion(model, { ...question, pictures: [] })).resolves.toEqual({ act: "pass" })
})

it("knows the time where the caller is", async () => {
  vi.useFakeTimers({ now: Date.UTC(2027, 0, 1, 23, 30) })
  const fetchModel = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(new Response(events("PASS"))))
  vi.stubGlobal("fetch", fetchModel)
  const told = async (zone?: string) => {
    await solveQuestion(getQuickModel(env)!, { words: "几点了", task: "几点了", history: [], pictures: [], bots: [], open: [], zone })
    return (JSON.parse(String(fetchModel.mock.lastCall![1]!.body)) as { messages: { content: string }[] }).messages[0]!.content
  }
  expect(await told("Asia/Shanghai")).toMatch(/现在是2027年1月2日星期六\D*07:30，昨天是2027年1月1日星期五，明天是2027年1月3日星期日。你看不到网页/)
  for (const zone of [undefined, "Nowhere/City"]) expect(await told(zone)).toContain("今天是2027年1月1日星期五，")
  vi.useRealTimers()
})

it("looks something up before it answers, when there is a search", async () => {
  const fetchAll = vi.fn<typeof fetch>()
  vi.stubGlobal("fetch", fetchAll)
  expect(getSearch(env)).toBeNull()
  expect(getSearch({ CALL_SEARCH_API_KEY: "s", CALL_SEARCH_URL: "https://find.test" })).toEqual({ url: "https://find.test", key: "s" })
  const search = getSearch({ CALL_SEARCH_API_KEY: "s" })!
  const found = (...results: object[]) => Response.json({ results: results.map((result) => ({ title: "天气", url: "https://weather.test/a?b", content: "小雨，最高9度", ...result })) })
  const words = "明天上海下雨吗"
  const asked = { words, task: words, history: [], pictures: [], bots: [{ id: "a", name: "Coder" }], open: [] }
  const onSearch = vi.fn()
  const solved = (...answers: Response[]) => {
    fetchAll.mockReset()
    onSearch.mockReset()
    for (const answer of answers) fetchAll.mockResolvedValueOnce(answer)
    return solveQuestion(getQuickModel(env)!, asked, undefined, search, onSearch)
  }
  const say = (text: string) => new Response(events(text))
  const body = (at: number) => JSON.parse(String(fetchAll.mock.calls[at]![1]!.body)) as { query: string; messages: { content: string }[] }

  await expect(solved(say("FIND 上海 天气 1月2日"), found({}, { content: "x".repeat(2_000) }), say("SAY 明天有小雨，最高九度。"))).resolves.toEqual({ act: "answer", text: "明天有小雨，最高九度。" })
  expect(onSearch).toHaveBeenCalledOnce()
  expect(fetchAll.mock.calls[1]![0]).toBe("https://api.tavily.com/search")
  expect(fetchAll.mock.calls[1]![1]!.headers).toMatchObject({ Authorization: "Bearer s" })
  expect(body(1).query).toBe("上海 天气 1月2日")
  expect(body(0).messages[0]!.content).toMatch(/今天是\d{4}年\d+月\d+日星期.，昨天是[^]*明天是[^]*你看不到时间[^]*FIND：/)
  expect(body(2).messages[1]!.content).toContain('"site":"weather.test"')
  expect(body(2).messages[1]!.content).toContain("针对“上海 天气 1月2日”搜到的内容")
  expect(body(2).messages[1]!.content).toContain("（要查的是“上海 天气 1月2日”）")
  expect(body(2).messages[1]!.content).not.toContain("x".repeat(701))

  fetchAll.mockReset()
  fetchAll
    .mockResolvedValueOnce(say("FIND 孔某人 孔某人的低维认知"))
    .mockResolvedValueOnce(found({ title: "孔某人的低维认知", url: "https://example.test/kong", content: "关注大模型与AI Agent的技术专栏" }))
    .mockResolvedValueOnce(say("孔某人是公众号孔某人的低维认知的作者，专注大模型和Agent。"))
  await expect(solveQuestion(getQuickModel(env)!, { ...asked, words: "搜一下这个人", task: "搜一下这个人", history: [{ role: "assistant", text: "文档作者是孔某人。" }] }, undefined, search)).resolves.toEqual({ act: "answer", text: "孔某人是公众号孔某人的低维认知的作者，专注大模型和Agent。" })
  expect(body(2).messages[1]!.content).toContain("针对“孔某人 孔某人的低维认知”搜到的内容")
  expect(body(2).messages[1]!.content).toContain("主人问的是：“搜一下这个人”（要查的是“孔某人 孔某人的低维认知”）")

  // What the web does not say goes to a bot, and so does everything when the search fails.
  for (const answers of [[found({}), say("PASS")], [found({}), say("SAY 抱歉，查不到。")], [found({}), say("结果里没有提到明天，无法确定。")], [found({}), new Response("", { status: 429 })], [found()], [new Response("bad key", { status: 401 })], [Response.json({ error: "x" })]]) {
    await expect(solved(say("FIND 上海 天气"), ...answers)).resolves.toEqual({ act: "pass" })
  }
  await expect(solved(say("SAY 你说的是哪个上海？"))).resolves.toMatchObject({ act: "answer" })
  await expect(solved(say("FIND"))).resolves.toEqual({ act: "pass" })
  for (const query of ["快递 SF 1234 5678 90", "(415) 555-0123", "a.b@mail.test 是谁"]) await expect(solved(say(`FIND ${query}`))).resolves.toEqual({ act: "pass" })
  expect(onSearch).not.toHaveBeenCalled()
  // A day is no such number.
  await expect(solved(say("FIND 上海 天气 2027-01-02"), found({}), say("有小雨。"))).resolves.toMatchObject({ act: "answer" })
  fetchAll.mockReset().mockResolvedValueOnce(say("FIND 上海 天气"))
  await expect(solveQuestion(getQuickModel(env)!, { ...asked, named: true }, undefined, search)).resolves.toEqual({ act: "pass" })
  expect(body(0).messages[0]!.content).not.toContain("FIND")
  fetchAll.mockReset().mockResolvedValueOnce(say("FIND 上海 天气"))
  await expect(solveQuestion(getQuickModel(env)!, asked)).resolves.toEqual({ act: "pass" })
  expect(fetchAll).toHaveBeenCalledOnce()
  expect(body(0).messages[0]!.content).not.toContain("FIND")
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

it("hears a promise that nothing came of yet", () => {
  for (const text of ["好的，我这就帮你搜附近的修车店。", "稍等，我这就去查。", "我这就去查，请稍等。", "好的，我这就让小玲帮你查快递。", "Sure, I’ll look that up. One moment."]) expect([text, endsInPromise(text)]).toEqual([text, true])
  for (const text of ["我来看看，这是一个红色的杯子。", "好的，那就不查了。", "吃完饭犯困挺常见的，要不先歇会儿？", "他正在写字。", "好的，那您就放心啦。", ""]) expect([text, endsInPromise(text)]).toEqual([text, false])
})
