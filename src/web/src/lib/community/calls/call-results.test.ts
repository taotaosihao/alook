import { expect, it } from "vitest"
import type { PassedTask } from "./call-session"
import { findResults, followTasks, isReceipt, type CallChat } from "./call-results"

const task = (id: string, seq: number, more: Partial<PassedTask> = {}): PassedTask => ({ id, text: id, bot: { id: "a", name: "A" }, since: 0, message: { id: `${id}-message`, seq }, ...more })
const says = (id: string, seq: number, content: string, to?: string) => ({ id, authorId: "a", content, seq, ...(to ? { replyTo: { id: `${to}-message` } } : {}) })
const chat = (messages: CallChat["messages"], working = false): CallChat => ({ bot: "a", messages, working })

it("tells a receipt from a result", () => {
  for (const text of ["收到，我看看。", "好的", "好的，我这就去查一下。", "稍等", "OK, let me check that.", "On it!", "好，我先看看日志，稍后告诉你", "我看看是不是网络问题", "等我 5 分钟"]) expect([text, isReceipt(text)]).toEqual([text, true])
  for (const text of ["叫《秧BOT》。", "好的，已经改完了。", "我查到了，是春晚的节目。", "Done.", "没有找到这个节目。", "It’s called Yang Bot, I looked it up.", "我查了一下，价格是99元", "我看是网络问题", "我觉得可以改成这个标题", "我看可以", "我查过，还没发货", "I checked: it was sent today", "Let me know which one you want", "我处理完了"]) expect([text, isReceipt(text)]).toEqual([text, false])
})

it("takes what quotes the request, also while the bot works on, and never the receipt", () => {
  const tasks = [task("t1", 1), task("t2", 2)]
  const messages = [says("r0", 3, "收到，我看看。", "t1"), says("r2", 4, "标题改好了", "t2")]
  expect(findResults(tasks, [chat(messages, true)], false, "")).toEqual([{ id: "r2", text: "标题改好了", tasks: ["t2"] }])
  expect(findResults(tasks, [chat([...messages, says("r1", 5, "叫《秧BOT》", "t1")], true)], false, "").map(({ id, tasks: done }) => [id, done])).toEqual([["r2", ["t2"]], ["r1", ["t1"]]])
})

it("takes the last word without a quote once the bot has stopped and read everything", () => {
  const tasks = [task("t1", 1)]
  const messages = [says("n1", 2, "先打开网页"), says("n2", 3, "叫《秧BOT》")]
  expect(findResults(tasks, [chat(messages, true)], true, "")).toEqual([])
  expect(findResults(tasks, [chat(messages)], false, "")).toEqual([])
  expect(findResults(tasks, [chat(messages)], true, "")).toEqual([{ id: "n2", text: "叫《秧BOT》", tasks: ["t1"] }])
  expect(findResults([task("t1", 4)], [chat(messages)], true, "")).toEqual([])
  // What the bot adds when all is done is told too. The call knows by its id whether it was already.
  expect(findResults([task("t1", 1, { done: true })], [chat(messages)], true, "")).toEqual([{ id: "n2", text: "叫《秧BOT》", tasks: ["t1"] }])
  expect(findResults([task("t1", 4, { done: true })], [chat(messages)], true, "")).toEqual([])
  expect(findResults([], [chat(messages)], true, "")).toEqual([])
  expect(findResults([task("t1", 1, { message: undefined })], [chat(messages)], true, "")).toEqual([])
})

it("keeps two bots apart, whoever is first", () => {
  const tasks = [task("t1", 1), task("t2", 1, { bot: { id: "b", name: "B" } })]
  const other: CallChat = { bot: "b", messages: [{ id: "b1", authorId: "b", content: "", seq: 2, replyTo: { id: "t2-message" } }], working: false }
  expect(findResults(tasks, [chat([]), other], true, "Look at the chat")).toEqual([{ id: "b1", text: "Look at the chat", tasks: ["t2"] }])
})

const bots = (working: boolean, online = true) => new Map([["a", { online, working }]])
/** What is known after each of these, one after the other. */
function stages(start: PassedTask, steps: readonly (readonly [CallChat["messages"], ReturnType<typeof bots> | null, boolean?])[]) {
  let tasks: readonly PassedTask[] = [start]
  return steps.map(([messages, states, settled = true]) => {
    tasks = followTasks(tasks, [chat(messages)], states, settled)
    return tasks[0]!.stage
  })
}

it("takes a bot for busy with a task only once it works or writes after it got it", () => {
  expect(stages(task("t1", 5), [[[], bots(false)], [[], bots(true)], [[], bots(false), false], [[], bots(false)], [[], bots(true)]])).toEqual(["waiting", "begun", "begun", "stopped", "begun"])
  expect(stages(task("t1", 5), [[[says("old", 4, "早")], bots(false)], [[says("r0", 6, "收到", "t1")], bots(false), false]])).toEqual(["waiting", "begun"])
})

it("does not take the work on something else for this", () => {
  const busy = task("t1", 5, { busy: true })
  expect(stages(busy, [[[], bots(true)], [[says("r0", 6, "标题改好了")], bots(true)], [[says("r0", 6, "标题改好了", "t0")], bots(false)], [[], bots(true)]])).toEqual(["busy", "busy", "waiting", "begun"])
  expect(stages(busy, [[[says("r0", 6, "收到", "t1")], bots(true)]])).toEqual(["begun"])
})

it("says when a bot cannot be reached, and nothing when it is not known", () => {
  expect(stages(task("t1", 5), [[[], bots(false, false)], [[], null], [[], new Map()], [[], bots(true)], [[], bots(false, false)], [[], bots(true)]])).toEqual(["away", undefined, undefined, "begun", "away", "begun"])
})

it("leaves everything as it is when nothing is new", () => {
  const tasks = followTasks([task("t1", 5), task("t2", 1, { done: true })], [], bots(false), true)
  expect(followTasks(tasks, [], bots(false), true)).toBe(tasks)
  expect(tasks[1]).not.toHaveProperty("stage")
})
