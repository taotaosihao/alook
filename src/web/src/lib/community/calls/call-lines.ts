/** Something said in the call, or what a bot found out. The voice is Alook, or the bot itself in a call without it. */
export type CallLine = { key: number; by: "caller" | "voice" | { id: string; name: string }; text: string }

const MAX_LINES = 100

const plain = (text: string) => text.replace(/[\s\p{P}]+/gu, "")

/** What is being said grows, and may come once more with small corrections at its end. */
function goesOn(from: string, to: string) {
  const [old, now] = [plain(from), plain(to)]
  return now.startsWith(old) || now.slice(0, 8) === old.slice(0, 8)
}

/** What was said in the call, in order. Every change makes a new list. */
export class CallLines {
  /** Still being said. */
  private open: number | null = null
  /** Answers that are shown already and get said later. */
  private readonly shown = new Set<string>()

  constructor(private lines: readonly CallLine[] = []) {}

  /** `late` when the voice had begun to answer before it was known what was asked. */
  asked(text: string, late = false) {
    return this.add("caller", text, late && this.lines.at(-1)?.by === "voice" ? this.lines.length - 1 : this.lines.length)
  }

  saying(text: string) {
    const said = text.trim()
    if (!said) return this.lines
    if (this.shown.delete(said)) {
      this.open = null
      return this.lines
    }
    const now = this.lines.find(({ key }) => key === this.open)
    if (now && goesOn(now.text, said)) return this.lines = this.lines.map((line) => line === now ? { ...line, text: said } : line)
    const lines = this.add("voice", said)
    this.open = lines.at(-1)!.key
    return lines
  }

  /** The voice has finished. Without a text it was broken off. */
  said(text = "") {
    const lines = this.saying(text)
    this.open = null
    return lines
  }

  /** An answer that is there before the voice says it. */
  answered(text: string) {
    const answer = text.trim()
    if (!answer) return this.lines
    this.shown.add(answer)
    return this.add("voice", answer)
  }

  found(bot: { id: string; name: string }, text: string) {
    return this.add(bot, text)
  }

  /** The caller went on talking, so the last thing asked is not finished yet. */
  takeBack() {
    const at = this.lines.findLastIndex(({ by }) => by === "caller")
    this.open = null
    return this.lines = this.lines.filter(({ by }, index) => index < at || (by !== "caller" && by !== "voice"))
  }

  private add(by: CallLine["by"], text: string, at = this.lines.length) {
    const key = Math.max(0, ...this.lines.map((line) => line.key)) + 1
    return this.lines = [...this.lines.slice(0, at), { key, by, text: text.trim() }, ...this.lines.slice(at)].slice(-MAX_LINES)
  }
}
