import { CallLines, type CallLine } from "./call-lines"
import type { CallSpeech, CallSpeechError, CallSpeechEvents } from "./call-speech"
import type { CallTurn } from "@alook/shared/call-quick"
import type { CallStage } from "@alook/shared/call-live"
import { speechLanguage, splitSpeech, takeSentences, toSpokenText, type CallLanguage } from "@alook/shared/call-text"

const LISTEN_START_LIMIT_MS = 15_000
const PAUSE_AFTER_SENTENCE_MS = 1_200
const PAUSE_AFTER_PARTIAL_MS = 2_500
/** Shorter with quick answers, because going on talking takes an answer back that has not been heard yet. */
const QUICK_PAUSE_AFTER_SENTENCE_MS = 700
const QUICK_PAUSE_AFTER_PARTIAL_MS = 1_500
/** After this long without a word, the bot's own answer is on its own. */
const QUICK_START_LIMIT_MS = 5_000
const MAX_HISTORY = 16
const MAX_HISTORY_TEXT = 1_000

/** Passed on to a bot. `since` counts in seconds of the call. */
export type PassedTask = {
  id: string
  text: string
  bot: { id: string; name: string }
  since: number
  words?: string
  /** What was said in the call before, for a bot that would not know what this is about. */
  before?: CallTurn[]
  /** The message that carried it. */
  message?: { id: string; seq: number }
  /** The bot has been at something else ever since it got this. */
  busy?: boolean
  begun?: boolean
  /** Left out while it is not known. */
  stage?: CallStage
  quiet?: true
  done?: true
}

export type CallState = {
  phase: "connecting" | "listening" | "speaking" | "typing"
  muted: boolean
  /** Something was said and the bot has not answered yet. */
  waiting: boolean
  seconds: number
  hearing: string
  said: string
  /** The instant answer. The bot may add to it or correct it. */
  quick: string
  lines: readonly CallLine[]
  /** No Alook in this call: what is heard are the words of the bot itself. */
  direct: boolean
  error: CallSpeechError | null
  sendFailed: boolean
  /** The caller can talk over the bot. */
  duplex: boolean
  /** Only the results of these are read out. Without it every reply of the bot is. */
  tasks: readonly PassedTask[] | null
}

export const initialCallState: CallState = {
  phase: "connecting", muted: false, waiting: false, seconds: 0, hearing: "", said: "", quick: "", lines: [], direct: false, error: null, sendFailed: false, duplex: false, tasks: null,
}

type CallOptions = {
  language: CallLanguage
  codeNotice: string
  createSpeech: (events: CallSpeechEvents) => CallSpeech
  /** Resolves to false when the message did not reach the server. `quick` is what the caller was already told. */
  send: (text: string, quick: string) => Promise<boolean>
  /** Yields an instant answer as it is written. Fails or yields nothing when there is none. */
  quick?: (text: string, history: CallTurn[], signal: AbortSignal) => AsyncIterable<string>
  /** What was in the chat before the call. */
  history?: CallTurn[]
  /** Replies that were already read in this call, and how long it has lasted. */
  heardReplies?: readonly string[]
  seconds?: number
  muted?: boolean
  lines?: readonly CallLine[]
}

/** One thing the caller said, while its instant answer is being written. */
type QuickTurn = { said: string; stop: AbortController; answer: string; unread: string; writing: boolean; heard: boolean; takenBack: boolean }

/** One call: turns speech into chat messages and reads the bot's replies aloud, one side at a time. */
export class CallSession {
  private state: CallState = initialCallState
  private readonly listeners = new Set<() => void>()
  private readonly heardReplies: Set<string>
  private readonly replies: string[] = []
  private readonly history: CallTurn[]
  private turn: QuickTurn | null = null
  /** Whether the last thing said got an instant answer. */
  private quickAnswers: boolean
  private moreWritten: (() => void) | null = null
  private readonly lines: CallLines
  private readonly speech: CallSpeech
  private readonly clock: ReturnType<typeof setInterval>
  private buffer = ""
  private partial = ""
  private pauseTimer: ReturnType<typeof setTimeout> | undefined
  private listenTimer: ReturnType<typeof setTimeout> | undefined
  private reading = false
  private stopReading = false
  private suspended = false
  private ended = false

  constructor(private readonly options: CallOptions) {
    this.history = [...options.history ?? []]
    this.heardReplies = new Set(options.heardReplies)
    this.lines = new CallLines(options.lines)
    this.state = { ...initialCallState, seconds: options.seconds ?? 0, muted: options.muted ?? false, lines: options.lines ?? [], direct: true }
    this.quickAnswers = options.quick !== undefined
    this.speech = options.createSpeech({
      onListening: () => {
        clearTimeout(this.listenTimer)
        if (!this.reading && !this.state.muted && !this.state.error) this.update({ phase: "listening" })
      },
      onPartial: (text) => this.hear("", text),
      onFinal: (text) => this.hear(text, ""),
      onError: (error) => {
        clearTimeout(this.listenTimer)
        this.flush()
        this.update({ error, ...(this.reading ? {} : { phase: "typing" }) })
      },
      onStopped: () => {
        clearTimeout(this.listenTimer)
        this.suspended = true
        this.stopReading = true
        this.moreWritten?.()
      },
    })
    this.clock = setInterval(() => this.update({ seconds: this.state.seconds + 1 }), 1_000)
    this.listen()
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly getState = () => this.state

  setMuted(muted: boolean) {
    if (muted) {
      this.flush()
      this.pauseListening()
    }
    this.update({ muted, hearing: "" })
    if (!muted && !this.reading) this.listen()
  }

  /** Tries the microphone again after a refusal or failure. */
  retryListening() {
    this.update({ error: null, phase: "connecting", muted: false })
    if (!this.reading) this.listen()
  }

  /** Stops the current reply so the person can talk. */
  interrupt() {
    this.replies.length = 0
    this.stopReading = true
    const turn = this.turn
    if (turn) {
      // The bot is told only what the caller heard.
      turn.answer = turn.answer.slice(0, turn.answer.length - turn.unread.length)
      turn.unread = ""
      turn.stop.abort()
    }
    this.moreWritten?.()
    this.speech.hush()
  }

  resume() {
    if (!this.suspended || this.ended) return
    this.suspended = false
    if (this.hasUnread()) void this.read()
    else if (!this.reading) this.listen()
  }

  say(text: string) {
    const said = text.trim()
    if (!said || this.ended) return
    this.update({ said, quick: "", lines: this.lines.asked(said), waiting: true, sendFailed: false })
    if (this.options.quick) void this.answerQuickly(said, this.options.quick)
    else this.deliver(said, "")
  }

  private deliver(said: string, quick: string) {
    this.remember("user", said)
    if (quick) this.remember("assistant", quick)
    void this.options.send(said, quick).then((sent) => {
      if (!sent && this.state.said === said) this.update({ waiting: false, sendFailed: true })
    })
  }

  private remember(role: CallTurn["role"], text: string) {
    const kept = text.trim().slice(0, MAX_HISTORY_TEXT)
    if (kept) this.history.push({ role, text: kept })
    if (this.history.length > MAX_HISTORY) this.history.splice(0, this.history.length - MAX_HISTORY)
  }

  /** Reads an instant answer while it is written. Then the bot gets both, so it can add to the answer or correct it. */
  private async answerQuickly(said: string, quick: NonNullable<CallOptions["quick"]>) {
    this.turn?.stop.abort()
    const turn: QuickTurn = this.turn = { said, stop: new AbortController(), answer: "", unread: "", writing: true, heard: false, takenBack: false }
    const limit = setTimeout(() => { if (!turn.answer) turn.stop.abort() }, QUICK_START_LIMIT_MS)
    try {
      for await (const text of quick(said, [...this.history], turn.stop.signal)) {
        if (turn.stop.signal.aborted) break
        turn.answer += text
        turn.unread += text
        if (this.state.said === said) this.update({ quick: turn.answer, lines: this.lines.saying(turn.answer) })
        this.moreWritten?.()
        void this.read()
      }
    } catch {
      // The bot answers by itself when the quick model cannot.
    }
    clearTimeout(limit)
    turn.writing = false
    if (turn.takenBack) return
    this.lines.said()
    this.quickAnswers = turn.answer !== ""
    this.deliver(said, turn.answer.trim())
    if (this.turn !== turn) return
    this.moreWritten?.()
    if (this.hasUnread()) void this.read()
    else this.turn = null
  }

  receive(replies: readonly { id: string; text: string }[]) {
    if (this.ended) return
    for (const { id, text } of replies) {
      if (this.heardReplies.has(id)) continue
      this.heardReplies.add(id)
      this.replies.push(text)
      this.remember("assistant", text)
      this.update({ waiting: this.turn?.writing === true, lines: this.lines.said(text) })
    }
    void this.read()
  }

  end() {
    if (this.ended) return
    this.ended = true
    clearTimeout(this.pauseTimer)
    clearTimeout(this.listenTimer)
    clearInterval(this.clock)
    this.replies.length = 0
    this.turn?.stop.abort()
    this.moreWritten?.()
    this.speech.end()
  }

  private listen() {
    if (this.ended || this.suspended || this.state.muted || this.state.error) return
    clearTimeout(this.listenTimer)
    this.listenTimer = setTimeout(() => {
      this.pauseListening()
      this.update({ error: "unavailable", phase: "typing" })
    }, LISTEN_START_LIMIT_MS)
    this.speech.listen(this.options.language)
  }

  private pauseListening() {
    clearTimeout(this.listenTimer)
    this.speech.pause()
  }

  private hear(final: string, partial: string) {
    if (this.ended || this.state.muted || this.reading || this.state.error) return
    clearTimeout(this.listenTimer)
    if (final.trim() || partial.trim()) this.takeBackUnheardTurn()
    if (final.trim()) this.buffer = `${this.buffer} ${final.trim()}`.trim()
    this.partial = partial.trim()
    this.update({ phase: "listening", hearing: `${this.buffer} ${this.partial}`.trim() })
    clearTimeout(this.pauseTimer)
    this.pauseTimer = setTimeout(() => {
      // A stuck partial would come back as a final result later, so start listening afresh.
      const unfinished = this.partial !== ""
      this.flush()
      if (this.hasUnread()) void this.read()
      else if (unfinished) this.listen()
    }, this.pauseLength())
  }

  private pauseLength() {
    if (this.quickAnswers) return this.partial ? QUICK_PAUSE_AFTER_PARTIAL_MS : QUICK_PAUSE_AFTER_SENTENCE_MS
    return this.partial ? PAUSE_AFTER_PARTIAL_MS : PAUSE_AFTER_SENTENCE_MS
  }

  /** The caller went on talking before hearing an answer, so both parts count as one thing said. */
  private takeBackUnheardTurn() {
    const turn = this.turn
    if (!turn?.writing || turn.heard) return
    this.turn = null
    turn.takenBack = true
    turn.stop.abort()
    this.buffer = `${turn.said} ${this.buffer}`.trim()
    this.update({ said: "", quick: "", lines: this.lines.takeBack(), waiting: false })
  }

  private hasUnread() {
    const turn = this.turn
    const text = !turn ? "" : turn.writing ? takeSentences(turn.unread, !turn.heard).ready : turn.unread
    return this.replies.length > 0 || text.trim() !== ""
  }

  private flush() {
    clearTimeout(this.pauseTimer)
    const text = `${this.buffer} ${this.partial}`.trim()
    this.buffer = this.partial = ""
    if (this.state.hearing) this.update({ hearing: "" })
    this.say(text)
  }

  private async read() {
    if (this.reading || this.suspended || this.ended || this.buffer || this.partial || !this.hasUnread()) return
    this.reading = true
    this.stopReading = false
    this.pauseListening()
    this.update({ phase: "speaking" })
    while (!this.ended && !this.stopReading) {
      const next = await this.nextToRead()
      if (next === null) break
      const text = toSpokenText(next, this.options.codeNotice)
      for (const chunk of splitSpeech(text)) {
        if (this.stopReading || this.ended) break
        await this.speech.speak(chunk, speechLanguage(chunk, this.options.language))
      }
    }
    this.reading = false
    if (this.ended) return
    this.update({ phase: this.state.error ? "typing" : "listening" })
    this.listen()
  }

  /** The instant answer comes first and is read to its end, then what the bot added. */
  private async nextToRead(): Promise<string | null> {
    for (let turn = this.turn; turn; turn = this.turn) {
      const { ready, rest } = takeSentences(turn.unread, !turn.heard)
      const text = turn.writing ? ready : turn.unread
      if (text.trim()) {
        turn.unread = turn.writing ? rest : ""
        turn.heard = true
        return text
      }
      if (!turn.writing) {
        this.turn = null
        break
      }
      await new Promise<void>((resolve) => { this.moreWritten = resolve })
      this.moreWritten = null
      if (this.stopReading || this.ended) return null
    }
    return this.replies.shift() ?? null
  }

  private update(change: Partial<CallState>) {
    if (this.ended) return
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }
}
