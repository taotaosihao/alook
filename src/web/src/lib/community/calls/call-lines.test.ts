import { expect, it } from "vitest"
import { CallLines, type CallLine } from "./call-lines"

const shown = (lines: readonly CallLine[]) => lines.map(({ by, text }) => `${typeof by === "string" ? by : by.name}: ${text}`)

it("lets one line grow while it is said, and begins a new one for the next", () => {
  const lines = new CallLines()
  lines.saying("早")
  const [line] = lines.saying("早上好，")
  lines.saying("早上好，今天有雨。")
  expect(lines.said("早上好！今天有雨。")).toEqual([{ ...line, text: "早上好！今天有雨。" }])
  expect(shown(lines.saying("早上好，带伞。"))).toEqual(["voice: 早上好！今天有雨。", "voice: 早上好，带伞。"])
  // Broken off, so what follows is something else.
  lines.said()
  expect(shown(lines.saying("早上好，带伞。还有"))).toHaveLength(3)
  expect(new Set(lines.saying("").map(({ key }) => key)).size).toBe(3)
})

it("puts a question before the answer that had begun already", () => {
  const lines = new CallLines()
  lines.said("你好。")
  lines.saying("好的，我这就去查")
  expect(shown(lines.asked("查天气", true))).toEqual(["voice: 你好。", "caller: 查天气", "voice: 好的，我这就去查"])
  expect(shown(lines.saying("好的，我这就去查天气。")).at(-1)).toBe("voice: 好的，我这就去查天气。")
  expect(shown(lines.asked("再查股价"))).toEqual(["voice: 你好。", "caller: 查天气", "voice: 好的，我这就去查天气。", "caller: 再查股价"])
  lines.found({ id: "lin", name: "小林" }, "有雨")
  expect(shown(lines.asked("那带伞", true)).slice(-2)).toEqual(["小林: 有雨", "caller: 那带伞"])
})

it("shows an answer once, although it is said later", () => {
  const lines = new CallLines()
  lines.asked("水几度开")
  lines.answered(" 一百度。 ")
  expect(shown(lines.saying("一百度。"))).toEqual(["caller: 水几度开", "voice: 一百度。"])
  expect(shown(lines.saying("还有事吗"))).toHaveLength(3)
  expect(lines.answered("")).toHaveLength(3)
})

it("takes back what was not finished, but keeps what a bot found meanwhile", () => {
  const lines = new CallLines([{ key: 7, by: "voice", text: "在" }])
  lines.asked("帮我查")
  lines.saying("查什么")
  lines.found({ id: "lin", name: "小林" }, "有雨")
  expect(shown(lines.takeBack())).toEqual(["voice: 在", "小林: 有雨"])
  for (let i = 0; i < 200; i++) lines.asked(`${i}`)
  expect(shown(lines.saying("好"))).toHaveLength(100)
})
