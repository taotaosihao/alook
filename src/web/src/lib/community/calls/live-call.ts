import { unpackCallSound, type CallClientMessage, type CallServerMessage } from "@alook/shared/call-live"
import { CALL_QUICK_MAX_TEXT, CALL_QUICK_MAX_TURNS, CALL_RECORD_MAX_TURNS, type CallTurn } from "@alook/shared/call-quick"
import { speechLanguage, type CallLanguage } from "@alook/shared/call-text"
import type { CallAudio, CallAudioEvents } from "./call-audio"
import { initialCallState, type CallState } from "./call-session"
import type { CallSpeech, CallSpeechEvents } from "./call-speech"

const RETRY_DELAYS_MS = [500, 1_500, 3_000]
/** A connection that lasted this long earns the full number of retries again. */
const STEADY_MS = 20_000
const READY_LIMIT_MS = 15_000

type LiveCallOptions = {
  language: CallLanguage
  history: CallTurn[]
  /** Opens a new session. */
  connect: (signal: AbortSignal) => Promise<WebSocket>
  /** Whether trying again is pointless, because this server or bot has no live sessions. */
  isFinal: (error: unknown) => boolean
  openAudio: (events: CallAudioEvents) => Promise<CallAudio>
  createSpeech: (events: CallSpeechEvents) => CallSpeech
  /** Keeps the view that belongs to what was just said. */
  look: () => void
  send: (text: string, quick: string, cut: string | undefined) => Promise<boolean>
  /** Keeps what was answered within the call in the chat. */
  record: (turns: CallTurn[], nonce: string) => Promise<boolean>
  view: () => string | null
  /** The call goes on without a live session. */
  onUnavailable: (soFar: { history: CallTurn[]; heardReplies: string[]; seconds: number; muted: boolean }) => void
}

/** One call over one connection. The server decides what is said when; this side hears, plays and posts to the chat. */
export class LiveCall {
  private state: CallState = initialCallState
  private readonly listeners = new Set<() => void>()
  private readonly history: CallTurn[]
  private readonly heardReplies = new Set<string>()
  /** Answered within the call and not in the chat yet. */
  private unrecorded: CallTurn[] = []
  /** Sent, but not confirmed. It goes out again unchanged. */
  private unconfirmed: { turns: CallTurn[]; nonce: string } | null = null
  private recording: Promise<void> = Promise.resolve()
  private waitingReplies: string[] = []
  private readonly clock: ReturnType<typeof setInterval>
  private readonly speech: CallSpeech
  private readLine: Promise<void> = Promise.resolve()
  private reading = 0
  private audio: CallAudio | null = null
  private playing = false
  private stopping = false
  private socket: WebSocket | null = null
  private readonly connection = new AbortController()
  private readyLimit: ReturnType<typeof setTimeout> | undefined
  private microphoneReady = false
  private ready = false
  private shownView: string | null = null
  private failures = 0
  private readyAt = 0
  private retry: ReturnType<typeof setTimeout> | undefined
  private idle = false
  private ended = false

  constructor(private readonly options: LiveCallOptions) {
    this.history = [...options.history]
    const ignore = () => undefined
    this.speech = options.createSpeech({ onListening: ignore, onPartial: ignore, onFinal: ignore, onError: ignore, onStopped: ignore })
    this.clock = setInterval(() => {
      this.update({ seconds: this.state.seconds + 1 })
    }, 1_000)
    void this.start()
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly getState = () => this.state

  setMuted(muted: boolean) {
    this.update({ muted, hearing: "" })
    this.updateMicrophone()
    if (!muted && this.idle) {
      this.idle = false
      void this.connect()
    }
  }

  retryListening() {
    this.update({ error: null, muted: false, phase: "connecting" })
    this.updateMicrophone()
    void this.openMicrophone()
  }

  interrupt() {
    this.stopping = true
    this.silence()
    this.post({ type: "interrupt" })
  }

  resume() { this.audio?.resume() }

  say(text: string) {
    const said = text.trim().slice(0, CALL_QUICK_MAX_TEXT)
    if (said) this.post({ type: "say", text: said })
  }

  receive(replies: readonly { id: string; text: string }[]) {
    if (this.ended) return
    for (const { id, text } of replies) {
      if (this.heardReplies.has(id)) continue
      this.heardReplies.add(id)
      this.remember("assistant", text)
      this.update({ waiting: false, reply: text })
      if (this.ready) this.post({ type: "reply", text })
      else this.waitingReplies.push(text)
    }
  }

  end() {
    if (this.ended) return
    this.ended = true
    void this.saveRecord()
    clearInterval(this.clock)
    clearTimeout(this.retry)
    clearTimeout(this.readyLimit)
    this.connection.abort()
    this.disconnect()
    this.speech.end()
    this.audio?.close()
  }

  private async start() {
    await this.connect()
    if (this.ended) return
    try {
      const audio = await this.options.openAudio({
        onSound: (sound) => { if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(sound) },
        onPlaying: (playing) => {
          this.playing = playing
          this.updatePhase()
        },
        onPlayed: (id, ms) => { this.post({ type: "played", id, ms }) },
        onSpoken: (id) => { this.post({ type: "spoken", id }) },
      })
      if (this.ended) {
        audio.close()
        return
      }
      this.audio = audio
      this.updateMicrophone()
      await this.openMicrophone()
    } catch {
      this.leave()
    }
  }

  private async openMicrophone() {
    try {
      await this.audio?.openMicrophone()
      this.microphoneReady = true
    } catch {
      this.update({ error: "denied" })
    }
    this.updatePhase()
  }

  private async connect() {
    clearTimeout(this.retry)
    this.readyLimit ??= setTimeout(() => this.leave(), READY_LIMIT_MS)
    try {
      const socket = await this.options.connect(this.connection.signal)
      if (this.ended) {
        socket.close(1000)
        return
      }
      this.socket = socket
      socket.binaryType = "arraybuffer"
      socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
        if (typeof data === "string") this.handle(JSON.parse(data) as CallServerMessage)
        else if (!this.stopping) {
          const { id, sound } = unpackCallSound(data)
          this.audio?.play(id, sound)
        }
      }
      socket.onclose = () => {
        if (this.socket === socket) this.lost()
      }
      const start = () => { this.post({ type: "start", language: this.options.language, history: this.history }) }
      if (socket.readyState === WebSocket.OPEN) start()
      else socket.onopen = start
    } catch (error) {
      if (this.ended) return
      if (this.options.isFinal(error)) this.leave()
      else this.lost()
    }
  }

  private disconnect() {
    const socket = this.socket
    this.socket = null
    this.ready = false
    this.shownView = null
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = null
      socket.close(1000)
    }
  }

  private lost() {
    this.stopping = false
    this.disconnect()
    this.silence()
    if (this.ended) return
    if (this.readyAt > 0 && Date.now() - this.readyAt > STEADY_MS) this.failures = 0
    this.readyAt = 0
    const delay = RETRY_DELAYS_MS[this.failures]
    this.failures += 1
    if (delay === undefined) {
      this.leave()
      return
    }
    this.update({ phase: "connecting", hearing: "" })
    this.retry = setTimeout(() => { void this.connect() }, delay)
  }

  private leave() {
    if (this.ended) return
    this.end()
    this.options.onUnavailable({ history: this.history, heardReplies: [...this.heardReplies], seconds: this.state.seconds, muted: this.state.muted })
  }

  private handle(message: CallServerMessage) {
    switch (message.type) {
      case "ready":
        clearTimeout(this.readyLimit)
        this.readyLimit = undefined
        this.ready = true
        this.readyAt = Date.now()
        this.update({ duplex: message.duplex })
        this.updatePhase()
        this.showView(this.options.view())
        for (const text of this.waitingReplies.splice(0)) this.post({ type: "reply", text })
        break
      case "hearing":
        this.update({ hearing: message.text })
        break
      case "asked":
        this.options.look()
        this.update({ said: message.text, quick: "", reply: "", waiting: true, sendFailed: false })
        break
      case "quick":
        this.update({ quick: message.text })
        break
      case "answered": {
        const { text, quick, cut } = message
        this.remember("user", text)
        this.remember("assistant", quick)
        // The bot reads the chat, so what led to this request goes there first.
        void this.saveRecord().then(() => this.options.send(text, quick, cut)).then((sent) => {
          if (!sent && this.state.said === text) this.update({ waiting: false, sendFailed: true })
        })
        break
      }
      case "settled":
        this.remember("user", message.text)
        this.remember("assistant", message.quick)
        for (const [role, text] of [["user", message.text], ["assistant", message.quick]] as const) {
          if (text.trim()) this.unrecorded.push({ role, text: text.trim().slice(0, CALL_QUICK_MAX_TEXT) })
        }
        if (this.unrecorded.length >= CALL_RECORD_MAX_TURNS) void this.saveRecord()
        this.update({ quick: message.quick, waiting: false })
        break
      case "say":
        if (message.device) this.read(message.id, message.text)
        break
      case "said":
        if (!this.stopping) this.audio?.finish(message.id)
        break
      case "clear":
        this.stopping = false
        if (message.after === undefined) this.silence()
        else this.audio?.clear(message.after)
        break
      case "over":
        if (message.reason !== "idle") break
        this.idle = true
        this.disconnect()
        this.update({ muted: true, waiting: false })
        this.updatePhase()
        this.updateMicrophone()
    }
  }

  /** The phone's own voice. It would be heard as the caller, so the microphone rests meanwhile. */
  private read(id: number, text: string) {
    const line = this.reading
    this.update({ duplex: false })
    this.readLine = this.readLine.then(async () => {
      if (line !== this.reading || this.ended) return
      this.playing = true
      this.updateMicrophone()
      this.updatePhase()
      await this.speech.speak(text, speechLanguage(text, this.options.language))
      this.playing = false
      this.updateMicrophone()
      this.updatePhase()
      if (line === this.reading) this.post({ type: "spoken", id })
    })
  }

  private silence() {
    this.reading += 1
    this.speech.hush()
    this.audio?.clear()
  }

  private updateMicrophone() {
    this.audio?.setMuted(this.state.muted || (this.playing && !this.state.duplex))
  }

  private updatePhase() {
    this.update({ phase: !this.ready && !this.idle ? "connecting" : this.playing ? "speaking" : this.state.error ? "typing" : this.microphoneReady ? "listening" : "connecting" })
  }

  showView(view: string | null) {
    if (!this.ready) return
    if (view === this.shownView) return
    this.shownView = view
    this.post(view === null ? { type: "blind" } : { type: "frame", picture: view })
  }

  /** Puts into the chat what is not there yet. Never fails: what did not arrive goes out with the next. */
  saveRecord(): Promise<void> {
    return this.recording = this.recording.then(async () => {
      while (this.unconfirmed || this.unrecorded.length > 0) {
        this.unconfirmed ??= { turns: this.unrecorded.splice(0, CALL_RECORD_MAX_TURNS), nonce: crypto.randomUUID() }
        if (!await this.options.record(this.unconfirmed.turns, this.unconfirmed.nonce)) return
        this.unconfirmed = null
      }
    })
  }

  private remember(role: CallTurn["role"], text: string) {
    const kept = text.trim().slice(0, CALL_QUICK_MAX_TEXT)
    if (kept) this.history.push({ role, text: kept })
    if (this.history.length > CALL_QUICK_MAX_TURNS) this.history.splice(0, this.history.length - CALL_QUICK_MAX_TURNS)
  }

  private post(message: CallClientMessage) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message))
  }

  private update(change: Partial<CallState>) {
    if (this.ended) return
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }
}
