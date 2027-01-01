import type { CallDecision } from "@alook/shared/call-model"
import { CALL_SAMPLE_RATE } from "@alook/shared/call-live"
import { CALL_QUICK_MAX_PICTURES, CALL_QUICK_MAX_TEXT, CALL_QUICK_MAX_TURNS, type CallTurn } from "@alook/shared/call-quick"
import { splitSpeech, takeSentences, toSpokenText } from "@alook/shared/call-text"
import { isSmallSound, plain } from "./listening"
import { leadIn, readText, type TalkMessage, type TalkOptions } from "./talk"

const BYTES_PER_MS = CALL_SAMPLE_RATE * 2 / 1_000
/** What was just played can still come back through the microphone for this long. */
const ECHO_TAIL_MS = 1_500
const ECHO_TAIL_MIN_LENGTH = 6
const codeNotices = { "zh-CN": "代码在聊天里。", "en-US": "The code is in the chat." }

export type Voice = {
  speak: (id: number, text: string) => void
  /** Stops everything, or everything after piece `after`. */
  cancel: (after?: number) => void
}

type Line = CallTurn & { heard: string }
type Turn = { text: string; line: Line; stop: AbortController; unread: string; begun: boolean; answered: boolean }
type Piece = { id: number; text: string; line: Line; bytes: number; playedMs: number }
type Reply = { text: string; id?: string; decision: CallDecision | null; decidedAt: number }

export type FlowOptions = Omit<TalkOptions, "sendSound" | "onLost"> & { voice: Voice | null }

/** Takes turns with the caller: answers quickly, lets the caller cut in, and fits the bot's slower replies into the talk. */
export class TalkFlow {
  private readonly talk: Line[]
  private readonly replies: Reply[] = []
  private pieces: Piece[] = []
  private turn: Turn | null = null
  private turns = 0
  private draft: { text: string; stop: AbortController; answer: Promise<ReadableStream<Uint8Array> | null> } | null = null
  /** Said before going on, and not answered yet. */
  private carried = ""
  private talking = false
  private deciding = false
  private nextId = 1
  private cut: string | undefined
  private views: string[] = []
  private askedView: string | undefined
  private lastPlayed = { text: "", at: 0 }
  private voice: Voice | null

  constructor(private readonly options: FlowOptions) {
    this.talk = options.history.map((turn) => ({ ...turn, heard: turn.text }))
    this.voice = options.voice
  }

  get duplex() { return this.voice !== null }

  heard(text: string) {
    if (!text.trim() || this.isEcho(text) || (this.pieces.length > 0 && isSmallSound(text))) return
    this.talking = true
    if (!this.takeBack()) this.stopSpeaking()
    this.options.send({ type: "hearing", text: this.join(text) })
  }

  probablyDone(text: string) {
    this.heard(text)
    if (!this.talking || !this.options.quick) return
    const asked = this.join(text)
    if (this.draft && plain(this.draft.text) === plain(asked)) return
    this.dropDraft()
    const stop = new AbortController()
    const answer = this.options.quick(asked, this.history(), this.views, stop.signal)
    answer.catch(() => undefined)
    this.draft = { text: asked, stop, answer }
  }

  goesOn() { this.dropDraft() }

  done(text: string) {
    this.heard(text)
    if (!this.talking) return
    this.talking = false
    this.options.send({ type: "hearing", text: "" })
    const asked = this.join(text)
    this.carried = ""
    if (asked) this.ask(asked)
    else this.pump()
  }

  receive(message: TalkMessage) {
    if (message.type === "reply") {
      this.replies.push({ text: message.text, id: message.id, decision: null, decidedAt: 0 })
      this.pump()
    } else if (message.type === "say") {
      this.talking = false
      this.carried = ""
      this.stopSpeaking()
      this.ask(message.text)
    } else if (message.type === "interrupt") {
      this.stopSpeaking()
      this.replies.length = 0
      this.options.send({ type: "clear" })
    } else if (message.type === "frame") {
      this.views = [...this.views, message.picture].slice(-CALL_QUICK_MAX_PICTURES)
    } else if (message.type === "blind") {
      this.views = []
    } else if (message.type === "played") {
      const piece = this.pieces.find(({ id }) => id === message.id)
      if (piece) piece.playedMs = message.ms
    } else if (message.type === "spoken") {
      this.spoken(message.id)
    }
  }

  /** False when the piece is no longer wanted. */
  addSound(id: number, bytes: number): boolean {
    const piece = this.pieces.find((candidate) => candidate.id === id)
    if (piece) piece.bytes += bytes
    return piece !== undefined
  }

  soundMade(id: number) {
    if (this.pieces.some((piece) => piece.id === id)) this.options.send({ type: "said", id })
  }

  /** The phone reads what the voice service could not. */
  voiceFailed(ids: number[]) {
    this.voice = null
    for (const piece of this.pieces) {
      if (ids.includes(piece.id)) this.options.send({ type: "say", id: piece.id, text: piece.text, device: true })
    }
  }

  close() {
    this.dropDraft()
    this.turn?.stop.abort()
  }

  private join(text: string) { return `${this.carried} ${text}`.trim().slice(0, CALL_QUICK_MAX_TEXT) }

  private history(): CallTurn[] {
    return this.talk.filter(({ text }) => text.trim()).slice(-CALL_QUICK_MAX_TURNS)
      .map(({ role, text }) => ({ role, text: text.trim().slice(0, CALL_QUICK_MAX_TEXT) }))
  }

  private isEcho(text: string) {
    const said = plain(text)
    if (this.pieces.length > 0) return said.length > 1 && plain(this.pieces.map((piece) => piece.text).join("") + this.lastPlayed.text).includes(said)
    return said.length >= ECHO_TAIL_MIN_LENGTH && Date.now() - this.lastPlayed.at < ECHO_TAIL_MS && plain(this.lastPlayed.text).includes(said)
  }

  private dropDraft() {
    this.draft?.stop.abort()
    this.draft = null
  }

  /** The caller went on before hearing an answer, so both parts count as one thing said. */
  private takeBack() {
    const turn = this.turn
    if (!turn || turn.answered || turn.line.heard || this.pieces.some(({ playedMs }) => playedMs > 0)) return false
    this.carried = turn.text
    turn.stop.abort()
    this.turn = null
    this.talk.splice(-2)
    if (this.pieces.length > 0) this.clear()
    return true
  }

  private ask(text: string) {
    const draft = this.draft && plain(this.draft.text) === plain(text) ? this.draft : null
    if (draft) this.draft = null
    else this.dropDraft()
    if (this.turn && !this.turn.answered) this.settle(this.turn)
    this.turn?.stop.abort()
    const stop = draft?.stop ?? new AbortController()
    const history = this.history()
    const line: Line = { role: "assistant", text: "", heard: "" }
    this.talk.push({ role: "user", text, heard: text }, line)
    const turn: Turn = this.turn = { text, line, stop, unread: "", begun: false, answered: false }
    this.turns += 1
    this.askedView = this.views.at(-1)
    this.options.send({ type: "asked", text })
    const answer = draft?.answer ?? this.options.quick?.(text, history, this.views, stop.signal) ?? Promise.resolve(null)
    void this.answer(turn, answer)
  }

  private async answer(turn: Turn, answer: Promise<ReadableStream<Uint8Array> | null>) {
    try {
      const stream = await answer
      if (stream) await readText(stream, (text) => {
        if (turn.stop.signal.aborted) return
        turn.line.text += text
        turn.unread += text
        this.options.send({ type: "quick", text: turn.line.text })
        const { ready, rest } = takeSentences(turn.unread, !turn.begun)
        if (!ready.trim()) return
        turn.unread = rest
        turn.begun = true
        this.say(ready, turn.line)
      })
    } catch {
      // The bot answers by itself when the quick model cannot.
    }
    if (turn.stop.signal.aborted) return
    if (turn.unread.trim()) this.say(turn.unread, turn.line)
    turn.unread = ""
    this.settle(turn)
    this.pump()
  }

  private settle(turn: Turn) {
    turn.answered = true
    this.options.send({ type: "answered", text: turn.text, quick: turn.line.text.trim(), ...(this.cut === undefined ? {} : { cut: this.cut }) })
    this.cut = undefined
  }

  private say(text: string, line: Line) {
    for (const chunk of splitSpeech(toSpokenText(text, codeNotices[this.options.language]))) {
      const id = this.nextId++
      this.pieces.push({ id, text: chunk, line, bytes: 0, playedMs: 0 })
      this.options.send({ type: "say", id, text: chunk, device: this.voice === null })
      this.voice?.speak(id, chunk)
    }
  }

  private spoken(id: number) {
    const count = this.pieces.findIndex((piece) => piece.id === id) + 1
    if (count === 0) return
    for (const piece of this.pieces.splice(0, count)) {
      piece.line.heard += piece.text
      this.lastPlayed = { text: piece.text, at: Date.now() }
    }
    this.pump()
  }

  private clear(after?: number) {
    this.pieces = after === undefined ? [] : this.pieces.filter(({ id }) => id <= after)
    this.voice?.cancel(after)
    this.options.send({ type: "clear", ...(after === undefined ? {} : { after }) })
  }

  /** From here on the talk holds only what the caller really heard. */
  private stopSpeaking() {
    const playing = this.pieces[0]
    if (playing) {
      const length = playing.bytes / BYTES_PER_MS
      const share = length > 0 ? Math.min(1, playing.playedMs / length) : 0
      playing.line.heard += playing.text.slice(0, Math.round(playing.text.length * share))
      this.lastPlayed = { text: playing.text, at: Date.now() }
    }
    const lines = new Set(this.pieces.map(({ line }) => line))
    const turn = this.turn
    const quickCut = turn !== null && (lines.has(turn.line) || !turn.answered)
    if (this.pieces.length > 0) this.clear()
    for (const line of lines) {
      // A reply nobody heard yet gets another chance.
      if (!line.heard && line !== turn?.line) this.replies.unshift({ text: line.text, decision: null, decidedAt: 0 })
      line.text = line.heard
    }
    if (!turn || !quickCut) return
    turn.stop.abort()
    turn.line.text = turn.line.heard
    if (turn.answered) this.cut = turn.line.heard
    else this.settle(turn)
  }

  /** Speaks the bot's next reply once there is room for it. */
  private pump() {
    if (this.talking || (this.turn && !this.turn.answered)) return
    const next = this.replies[0]
    if (!next) return
    if (next.decision === null || next.decidedAt !== this.turns) {
      void this.decide(next)
      return
    }
    if (next.decision === "SKIP") {
      this.told(next)
      this.replies.shift()
      this.pump()
      return
    }
    const playing = this.pieces[0]
    if (playing) {
      if (next.decision !== "CORRECT" || playing.line !== this.turn?.line) return
      if (this.pieces.length > 1) this.clear(playing.id)
      playing.line.text = playing.line.heard + playing.text
    }
    this.told(next)
    this.replies.shift()
    const line: Line = { role: "assistant", text: next.text, heard: "" }
    this.talk.push(line)
    this.say(leadIn(next.decision, next.text, this.options.language), line)
    if (this.pieces.length === 0) this.pump()
  }

  private told({ id }: Reply) { if (id) this.options.send({ type: "told", id }) }

  private async decide(reply: Reply) {
    if (this.deciding) return
    this.deciding = true
    const at = this.turns
    const now = this.views.at(-1)
    const pictures = this.askedView && now && this.askedView !== now ? { then: this.askedView, now } : null
    reply.decision = await this.options.decide({ history: this.history(), reply: reply.text, pictures })
    reply.decidedAt = at
    this.deciding = false
    this.pump()
  }
}
