import { expect, it } from "vitest"
import { parseAnsi } from "./ansi"

const E = "\u001b"

it("reads colors and weights and resets them", () => {
  expect(parseAnsi(`a${E}[1;31mb${E}[0mc${E}[38;5;196md${E}[39m${E}[48;2;1;2;3me${E}[m${E}[38:2::9:8:7mf`)).toEqual([
    { text: "a" },
    { text: "b", style: { color: "#f87171", fontWeight: 600 } },
    { text: "c" },
    { text: "d", style: { color: "rgb(255, 0, 0)" } },
    { text: "e", style: { backgroundColor: "rgb(1, 2, 3)" } },
    { text: "f", style: { color: "rgb(9, 8, 7)" } },
  ])
  expect(parseAnsi(`${E}[7mx${E}[27my${E}[2;4;9mz${E}[4:0;22;29mw`)).toEqual([
    { text: "x", style: { color: "var(--background)", backgroundColor: "var(--foreground)" } },
    { text: "y" },
    { text: "z", style: { opacity: 0.6, textDecorationLine: "underline line-through" } },
    { text: "w" },
  ])
})

it("drops every other control code and keeps the text as it is", () => {
  const screen = `${E}]8;;https://example.com${E}\\link${E}]8;;${E}\\ ${E}]0;title\u0007${E}[?25l${E}[2K${E}(B│ <b>中文</b>\n❯ ${E}`
  expect(parseAnsi(screen).map(({ text }) => text).join("")).toBe("link │ <b>中文</b>\n❯ ")
  expect(parseAnsi(`${E}[38;5;999mx${E}[38;2;1mz`).every(({ style }) => !JSON.stringify(style).includes("NaN"))).toBe(true)
})
