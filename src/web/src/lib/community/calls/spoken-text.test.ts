import { describe, expect, it } from "vitest"
import { speechLanguage, splitSpeech, takeSentences, toSpokenText } from "./spoken-text"

describe("spoken text", () => {
  it("reads a reply without markup, links or code", () => {
    const reply = "## 完成 ✅\n\n**构建**通过，见 [日志](https://x.test/a)。\n\n```sh\npnpm build\n```\n- 第一项 `foo`\n\n| 名称 | 值 |\n|---|---|\n| a | 1 |"
    expect(toSpokenText(reply, "代码在聊天里。")).toBe("完成\n构建通过，见 日志。\n代码在聊天里。\n第一项 foo\n名称, 值\na, 1")
  })

  it("keeps arithmetic and file names intact", () => {
    expect(toSpokenText("2 * 3 = 6, see my_file_name.ts", "")).toBe("2 * 3 = 6, see my_file_name.ts")
  })

  it("splits long text into short passages without losing any of it", () => {
    const text = `${"很长的一句话。".repeat(60)}${"x".repeat(500)}`
    const chunks = splitSpeech(text)
    expect(chunks.every((chunk) => chunk.length <= 160)).toBe(true)
    expect(chunks.join("")).toBe(text)
    expect(splitSpeech(" \n ")).toEqual([])
  })

  it("chooses the voice by the script of the text", () => {
    expect(speechLanguage("用 React 写", "en-US")).toBe("zh-CN")
    expect(speechLanguage("All done", "zh-CN")).toBe("en-US")
    expect(speechLanguage("42", "zh-CN")).toBe("zh-CN")
  })

  it("takes only finished sentences from an answer that is still arriving", () => {
    expect(takeSentences("版本是 3.5。还", false)).toEqual({ ready: "版本是 3.5。", rest: "还" })
    expect(takeSentences("It is 3.", false)).toEqual({ ready: "", rest: "It is 3." })
    expect(takeSentences("看起来没问题，我再", true)).toEqual({ ready: "看起来没问题，", rest: "我再" })
    expect(takeSentences("看起来没问题，我再", false).ready).toBe("")
  })
})
