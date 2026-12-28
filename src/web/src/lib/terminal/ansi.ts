import type { CSSProperties } from "react"

export type AnsiSpan = { text: string; style?: CSSProperties }

/** Colors 0 to 15, readable on a dark background. */
const PALETTE = [
  "#52525b", "#f87171", "#4ade80", "#facc15", "#60a5fa", "#c084fc", "#22d3ee", "#d4d4d8",
  "#71717a", "#fca5a5", "#86efac", "#fde047", "#93c5fd", "#d8b4fe", "#67e8f9", "#fafafa",
]
const ESC = String.fromCharCode(27)
const BEL = String.fromCharCode(7)
/** Group 1 is a style. Everything else that matches moves the cursor or talks to the terminal, and is dropped. */
const CONTROL = new RegExp([
  `${ESC}\\[([0-9;:]*)m`,
  `${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`,
  `${ESC}\\[[0-9;:?<=>]*[ -/]*[@-~]`,
  `${ESC}[()][0-9A-Za-z]`,
  `${ESC}.?`,
  `[${String.fromCharCode(14)}${String.fromCharCode(15)}\\r]`,
].join("|"), "g")

type Style = { fg?: string; bg?: string; bold?: boolean; dim?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; inverse?: boolean }

const channel = (value: number | undefined) => Math.min(255, Math.max(0, Math.trunc(value ?? 0) || 0))
const rgb = (values: readonly number[]) => `rgb(${channel(values[0])}, ${channel(values[1])}, ${channel(values[2])})`

function indexed(value: number | undefined): string {
  const n = channel(value)
  if (n < 16) return PALETTE[n]!
  if (n >= 232) return rgb(Array<number>(3).fill(8 + (n - 232) * 10))
  const level = (step: number) => (step === 0 ? 0 : 55 + step * 40)
  return rgb([Math.floor((n - 16) / 36), Math.floor((n - 16) / 6) % 6, (n - 16) % 6].map(level))
}

function restyle(style: Style, raw: string): Style {
  const codes = raw.split(";")
  let next = style
  for (let i = 0; i < codes.length; i += 1) {
    const parts = codes[i]!.split(":").map(Number)
    const code = parts[0]!
    if (code === 0) next = {}
    else if (code === 1) next = { ...next, bold: true }
    else if (code === 2) next = { ...next, dim: true }
    else if (code === 3) next = { ...next, italic: true }
    else if (code === 4) next = { ...next, underline: parts[1] !== 0 }
    else if (code === 7) next = { ...next, inverse: true }
    else if (code === 9) next = { ...next, strike: true }
    else if (code === 22) next = { ...next, bold: false, dim: false }
    else if (code === 23) next = { ...next, italic: false }
    else if (code === 24) next = { ...next, underline: false }
    else if (code === 27) next = { ...next, inverse: false }
    else if (code === 29) next = { ...next, strike: false }
    else if (code >= 30 && code <= 37) next = { ...next, fg: PALETTE[code - 30] }
    else if (code === 39) next = { ...next, fg: undefined }
    else if (code >= 40 && code <= 47) next = { ...next, bg: PALETTE[code - 40] }
    else if (code === 49) next = { ...next, bg: undefined }
    else if (code >= 90 && code <= 97) next = { ...next, fg: PALETTE[code - 82] }
    else if (code >= 100 && code <= 107) next = { ...next, bg: PALETTE[code - 92] }
    else if (code === 38 || code === 48 || code === 58) {
      // Both 38;2;r;g;b and 38:2::r:g:b are in use. 58 is the color of an underline, which is not shown.
      const inline = parts.length > 1
      const values = inline ? parts.slice(1) : codes.slice(i + 1, i + 5).map(Number)
      const color = values[0] === 2 ? rgb(inline ? values.slice(-3) : values.slice(1)) : indexed(values[1])
      if (!inline) i += values[0] === 2 ? 4 : 2
      if (code === 38) next = { ...next, fg: color }
      else if (code === 48) next = { ...next, bg: color }
    }
  }
  return next
}

function css({ fg, bg, bold, dim, italic, underline, strike, inverse }: Style): CSSProperties | undefined {
  const color = inverse ? bg ?? "var(--background)" : fg
  const backgroundColor = inverse ? fg ?? "var(--foreground)" : bg
  const line = [underline && "underline", strike && "line-through"].filter(Boolean).join(" ")
  const style: CSSProperties = {
    ...(color ? { color } : {}),
    ...(backgroundColor ? { backgroundColor } : {}),
    ...(bold ? { fontWeight: 600 } : {}),
    ...(dim ? { opacity: 0.6 } : {}),
    ...(italic ? { fontStyle: "italic" } : {}),
    ...(line ? { textDecorationLine: line } : {}),
  }
  return Object.keys(style).length > 0 ? style : undefined
}

/** Turns a captured terminal screen into styled pieces of plain text. */
export function parseAnsi(screen: string): AnsiSpan[] {
  const spans: AnsiSpan[] = []
  let style: Style = {}
  let from = 0
  const push = (text: string) => {
    if (!text) return
    const look = css(style)
    spans.push(look ? { text, style: look } : { text })
  }
  for (const match of screen.matchAll(CONTROL)) {
    push(screen.slice(from, match.index))
    from = match.index + match[0].length
    if (match[1] !== undefined) style = restyle(style, match[1])
  }
  push(screen.slice(from))
  return spans
}
