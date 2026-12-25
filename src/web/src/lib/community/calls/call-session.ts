import type { CallSpeech, CallSpeechError, CallSpeechEvents } from "./call-speech"
import { speechLanguage, splitSpeech, toSpokenText, type CallLanguage } from "./spoken-text"

const PAUSE_AFTER_SENTENCE_MS = 1_200
const PAUSE_AFTER_PARTIAL_MS = 2_500

export type CallState = {
  phase: "connecting" | "listening" | "speaking" | "typing"
  muted: boolean
  /** Something was said and the bot has not answered yet. */
  waiting: boolean
  seconds: number
  hearing: string
  said: string
  reply: string
  error: CallSpeechError | null
  sendFailed: boolean
}

type CallOptions = {
  language: CallLanguage
  codeNotice: string
  createSpeech: (events: CallSpeechEvents) => CallSpeech
  /** Resolves to false when the message did not reach the server. */
  send: (text: string) => Promise<boolean>
}

/** One call: turns speech into chat messages and reads the bot's replies aloud, one side at a time. */
export class CallSession {
  private state: CallState = {
    phase: "connecting", muted: false, waiting: false, seconds: 0, hearing: "", said: "", reply: "", error: null, sendFailed: false,
  }
  private readonly listeners = new Set<() => void>()
  private readonly heardReplies = new Set<string>()
  private readonly replies: string[] = []
  private readonly speech: CallSpeech
  private readonly clock: ReturnType<typeof setInterval>
  private buffer = ""
  private partial = ""
  private pauseTimer: ReturnType<typeof setTimeout> | undefined
  private reading = false
  private stopReading = false
  private suspended = false
  private ended = false

  constructor(private readonly options: CallOptions) {
    this.speech = options.createSpeech({
      onListening: () => { if (!this.reading && !this.state.muted) this.update({ phase: "listening" }) },
      onPartial: (text) => this.hear("", text),
      onFinal: (text) => this.hear(text, ""),
      onError: (error) => {
        this.flush()
        this.update({ error, ...(this.reading ? {} : { phase: "typing" }) })
      },
      onStopped: () => { this.suspended = true; this.stopReading = true },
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
      this.speech.pause()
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
    this.speech.hush()
  }

  resume() {
    if (!this.suspended || this.ended) return
    this.suspended = false
    if (this.replies.length > 0) void this.read()
    else if (!this.reading) this.listen()
  }

  say(text: string) {
    const said = text.trim()
    if (!said || this.ended) return
    this.update({ said, reply: "", waiting: true, sendFailed: false })
    void this.options.send(said).then((sent) => {
      if (!sent && this.state.said === said) this.update({ waiting: false, sendFailed: true })
    })
  }

  receive(replies: readonly { id: string; text: string }[]) {
    if (this.ended) return
    for (const { id, text } of replies) {
      if (this.heardReplies.has(id)) continue
      this.heardReplies.add(id)
      this.replies.push(text)
      this.update({ waiting: false, reply: text })
    }
    void this.read()
  }

  end() {
    if (this.ended) return
    this.ended = true
    clearTimeout(this.pauseTimer)
    clearInterval(this.clock)
    this.replies.length = 0
    this.speech.end()
  }

  private listen() {
    if (this.ended || this.suspended || this.state.muted || this.state.error) return
    this.speech.listen(this.options.language)
  }

  private hear(final: string, partial: string) {
    if (this.ended || this.state.muted || this.reading) return
    if (final.trim()) this.buffer = `${this.buffer} ${final.trim()}`.trim()
    this.partial = partial.trim()
    this.update({ hearing: `${this.buffer} ${this.partial}`.trim() })
    clearTimeout(this.pauseTimer)
    this.pauseTimer = setTimeout(() => {
      // A stuck partial would come back as a final result later, so start listening afresh.
      const unfinished = this.partial !== ""
      this.flush()
      if (this.replies.length > 0) void this.read()
      else if (unfinished) this.listen()
    }, this.partial ? PAUSE_AFTER_PARTIAL_MS : PAUSE_AFTER_SENTENCE_MS)
  }

  private flush() {
    clearTimeout(this.pauseTimer)
    const text = `${this.buffer} ${this.partial}`.trim()
    this.buffer = this.partial = ""
    if (this.state.hearing) this.update({ hearing: "" })
    this.say(text)
  }

  private async read() {
    if (this.reading || this.suspended || this.replies.length === 0 || this.buffer || this.partial) return
    this.reading = true
    this.stopReading = false
    this.speech.pause()
    this.update({ phase: "speaking" })
    while (!this.ended && !this.stopReading && this.replies.length > 0) {
      const text = toSpokenText(this.replies.shift()!, this.options.codeNotice)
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

  private update(change: Partial<CallState>) {
    if (this.ended) return
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }
}
