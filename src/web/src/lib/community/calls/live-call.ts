import { CALL_MAX_BOTS, CALL_MAX_TASKS, unpackCallSound, type CallClientMessage, type CallServerMessage } from "@alook/shared/call-live"
import { CALL_QUICK_MAX_TEXT, CALL_QUICK_MAX_TURNS, CALL_RECORD_MAX_TURNS, type CallTurn } from "@alook/shared/call-quick"
import { pointsBack } from "@alook/shared/call-order"
import { speechLanguage, type CallLanguage } from "@alook/shared/call-text"
import type { CallAudio, CallAudioEvents } from "./call-audio"
import { CallLines, type CallLine } from "./call-lines"
import { followTasks, type BotStates, type CallChat, type CallResult } from "./call-results"
import { initialCallState, type CallState, type PassedTask } from "./call-session"
import type { CallSpeech, CallSpeechEvents } from "./call-speech"

/** A record goes out from this many turns on. A question with its answer still fits in then. */
const RECORD_FROM = 8
const RECORD_OWN = 2
/** So much of the call goes to another bot when it could not know what a request is about. */
const TURNS_BEFORE = 4
const RETRY_DELAYS_MS = [500, 1_500, 3_000]
/** A connection that lasted this long earns the full number of retries again. */
const STEADY_MS = 20_000
const READY_LIMIT_MS = 15_000

/** Something to put into the chat with a bot. */
export type CallRequest = {
  /** The one from which the view was kept. */
  id?: string
  /** What this is the same as, with the same view, and who had it. */
  instead?: { id: string; name: string }
  /** Null for the bot of this call. */
  bot: string | null
  text: string
  words?: string
  quick: string
  cut?: string
  /** What was said in the call before, for a bot that would not know what this is about. */
  before?: CallTurn[]
  /** The bot shall answer this message when it is done. */
  task: boolean
}

type LiveCallOptions = {
  bot: { id: string; name: string }
  /** Said when a request did not reach the bot. */
  notSent: string
  language: CallLanguage
  history: CallTurn[]
  /** Opens a new session. */
  connect: (signal: AbortSignal) => Promise<WebSocket>
  /** Whether trying again is pointless, because this server or bot has no live sessions. */
  isFinal: (error: unknown) => boolean
  openAudio: (events: CallAudioEvents) => Promise<CallAudio>
  createSpeech: (events: CallSpeechEvents) => CallSpeech
  /** Keeps the view that belongs to what was just said. */
  look: (id: string | undefined) => void
  send: (request: CallRequest) => Promise<{ id: string; seq: number } | null>
  /** Tells a bot that another one does it now. */
  takeBack: (task: PassedTask, by: string) => void
  /** Keeps what was answered within the call in the chat. */
  record: (turns: CallTurn[], nonce: string) => Promise<boolean>
  view: () => string | null
  /** The call goes on without a live session. */
  onUnavailable: (soFar: { history: CallTurn[]; heardReplies: string[]; unheard: string[]; seconds: number; muted: boolean; lines: readonly CallLine[] }) => void
}

/** One call over one connection. The server decides what is said when; this side hears, plays and posts to the chat. */
export class LiveCall {
  private state: CallState = initialCallState
  private readonly listeners = new Set<() => void>()
  private readonly history: CallTurn[]
  private readonly heardReplies = new Set<string>()
  private readonly lines = new CallLines()
  /** Answered within the call and not in the chat yet. */
  private unrecorded: CallTurn[] = []
  /** What the bot last said by itself. It goes into the chat with the next question. */
  private own: CallTurn[] = []
  /** Sent, but not confirmed. It goes out again unchanged. */
  private unconfirmed: { turns: CallTurn[]; nonce: string } | null = null
  private recording: Promise<void> = Promise.resolve()
  /** Results that the server has not begun to say. A new session gets them again. */
  private untold: CallResult[] = []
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
  private watch: string | null = null
  private bots: BotStates | null = null
  /** What the server knows about the tasks. Null when it does not want to know. */
  private progress: string | null = null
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

  receive(replies: readonly (Omit<CallResult, "tasks"> & Partial<CallResult>)[]) {
    if (this.ended) return
    const known = this.untold.length
    for (const { id, text, tasks = [] } of replies) {
      if (this.heardReplies.has(id)) continue
      this.heardReplies.add(id)
      const result = { id, text, tasks }
      const by = this.state.tasks?.find((task) => tasks.includes(task.id))?.bot
      const unwanted = tasks.length > 0 && tasks.every((task) => this.state.tasks?.find((one) => one.id === task)?.quiet)
      if (unwanted) this.keep(result)
      else this.untold.push(result)
      this.update({
        waiting: false,
        ...(text === this.options.notSent ? {} : { lines: this.state.tasks ? this.lines.found(by ?? this.options.bot, text) : this.lines.said(text) }),
        tasks: this.state.tasks?.map((task) => tasks.includes(task.id) ? { ...task, done: true as const } : task) ?? null,
      })
    }
    if (this.ready) this.tell(this.untold.slice(known))
  }

  /** Watches how far the bots are. */
  follow(chats: readonly CallChat[], bots: BotStates | null, settled: boolean) {
    if (this.ended) return
    this.bots = bots
    const { tasks } = this.state
    const next = tasks && followTasks(tasks, chats, bots, settled)
    if (next !== tasks) this.update({ tasks: next })
    this.reportProgress()
  }

  private openTasks() {
    return (this.state.tasks ?? []).filter(({ done }) => !done).slice(-CALL_MAX_TASKS)
  }

  private reportProgress() {
    if (!this.ready || this.progress === null) return
    const message = {
      type: "progress" as const,
      tasks: this.openTasks().flatMap(({ id, stage }) => stage ? [{ id, stage }] : []),
      away: [...this.bots ?? []].flatMap(([id, { online }]) => online ? [] : [id]).slice(0, CALL_MAX_BOTS),
    }
    const progress = JSON.stringify(message)
    if (progress === this.progress) return
    this.progress = progress
    this.post(message)
  }

  private keep({ text, tasks }: CallResult) {
    this.remember("assistant", text)
    // The other chats keep what is said there. This one gets to know it too.
    const by = this.state.tasks?.find(({ id }) => tasks.includes(id))
    if (by && by.bot.id !== this.options.bot.id) this.unrecorded.push({ role: "assistant", text: `${by.bot.name}: ${text}`.slice(0, CALL_QUICK_MAX_TEXT) })
  }

  private tell(results: readonly CallResult[]) {
    for (const { id, text, tasks } of results) this.post({ type: "reply", id, text, ...(tasks.length > 0 ? { tasks } : {}) })
    // A server that does not report `told` gets them once.
    if (this.state.tasks) return
    for (const { text } of results) this.remember("assistant", text)
    this.untold = this.untold.filter((result) => !results.includes(result))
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
      const start = () => {
        const open = this.openTasks()
          .map(({ id, text, bot, since, quiet, stage }) => ({ id, text, bot: bot.id, seconds: this.state.seconds - since, ...(quiet ? { quiet } : {}), ...(stage ? { stage } : {}) }))
        this.post({ type: "start", language: this.options.language, history: this.history, passes: true, states: true, zone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...(this.watch ? { watch: this.watch } : {}), ...(open.length > 0 ? { open } : {}) })
      }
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
    this.options.onUnavailable({ history: this.history, heardReplies: [...this.heardReplies].filter((id) => !this.untold.some((result) => result.id === id)), unheard: this.untold.map(({ id }) => id), seconds: this.state.seconds, muted: this.state.muted, lines: this.state.lines })
  }

  private handle(message: CallServerMessage) {
    switch (message.type) {
      case "ready":
        clearTimeout(this.readyLimit)
        this.readyLimit = undefined
        this.ready = true
        this.readyAt = Date.now()
        this.update({ duplex: message.duplex, direct: !message.passes, tasks: message.passes ? this.state.tasks ?? [] : null })
        this.updatePhase()
        this.showView(this.options.view())
        this.progress = message.states ? "" : null
        this.reportProgress()
        this.tell(this.untold)
        break
      case "hearing":
        this.update({ hearing: message.text })
        break
      case "asked":
        this.options.look(message.id)
        this.update({ said: message.text, quick: "", lines: this.lines.asked(message.text, message.late), waiting: true, sendFailed: false })
        break
      case "quick":
        this.update({ quick: message.text, lines: this.lines.saying(message.text) })
        break
      case "watching":
        this.watch = message.what
        break
      case "spoke":
        this.remember("assistant", message.text)
        this.update({ lines: this.lines.said(message.text) })
        this.own = [...this.own, { role: "assistant" as const, text: message.text }].slice(-RECORD_OWN)
        break
      case "answered": {
        const { text, quick, cut } = message
        this.unrecorded.push(...this.own.splice(0))
        this.remember("user", text)
        this.remember("assistant", quick)
        // The bot reads the chat, so what led to this request goes there first.
        void this.saveRecord().then(() => this.options.send({ bot: null, text, quick, ...(cut === undefined ? {} : { cut }), task: false })).then((sent) => {
          if (!sent && this.state.said === text) this.update({ waiting: false, sendFailed: true })
        })
        break
      }
      case "passed":
        this.passOn(message)
        break
      case "told": {
        const told = this.untold.find(({ id }) => id === message.id)
        if (!told) break
        this.untold = this.untold.filter((result) => result !== told)
        this.keep(told)
        break
      }
      case "dropped":
        this.changeTasks(message.tasks, { quiet: true })
        break
      case "settled":
        this.remember("user", message.text)
        this.remember("assistant", message.quick)
        this.unrecorded.push(...this.own.splice(0))
        for (const [role, text] of [["user", message.text], ["assistant", message.quick]] as const) {
          if (text.trim()) this.unrecorded.push({ role, text: text.trim().slice(0, CALL_QUICK_MAX_TEXT) })
        }
        if (this.unrecorded.length >= RECORD_FROM) void this.saveRecord()
        this.update({ quick: message.quick, lines: this.lines.answered(message.quick), waiting: false })
        break
      case "say":
        if (message.device) this.read(message.id, message.text)
        break
      case "said":
        if (!this.stopping) this.audio?.finish(message.id)
        break
      case "clear":
        this.stopping = false
        this.lines.said()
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

  private passOn({ task: id, bot = this.options.bot, text, words, quick, instead }: Extract<CallServerMessage, { type: "passed" }>) {
    this.unrecorded.push(...this.own.splice(0))
    const taken = this.state.tasks?.find((task) => task.id === instead)
    if (taken) {
      this.changeTasks([taken.id], { quiet: true, done: true })
      this.options.takeBack(taken, bot.name)
    }
    const before = taken ? taken.before : this.history.filter((turn) => !this.options.history.includes(turn)).slice(-TURNS_BEFORE)
    const asked = taken ? taken.words : words
    this.remember("user", words ?? text)
    this.remember("assistant", quick)
    if (bot.id !== this.options.bot.id) this.unrecorded.push({ role: "user", text: words ?? text })
    const task: PassedTask = { id, bot, text, since: this.state.seconds, words: asked, before, busy: this.bots?.get(bot.id)?.working }
    // The finished ones stay for a while, because a bot may add something to them.
    this.update({ waiting: false, tasks: [...this.state.tasks ?? [], task].slice(-2 * CALL_MAX_TASKS) })
    void this.saveRecord().then(() => this.options.send({
      id, bot: bot.id, text, words: asked, quick, task: true,
      // The bot of the call has the record of it, and the chat with that one is not for others.
      ...(bot.id !== this.options.bot.id && before?.length && pointsBack(text, bot) && { before }), ...(taken && { instead: { id: taken.id, name: taken.bot.name } }),
    })).then((message) => {
      if (message) return this.changeTasks([id], { message })
      if (this.state.said === (words ?? text)) this.update({ sendFailed: true })
      this.receive([{ id: `unsent-${id}`, text: this.options.notSent, tasks: [id] }])
    })
  }

  private changeTasks(ids: readonly string[], change: Partial<PassedTask>) {
    this.update({ tasks: this.state.tasks?.map((task) => ids.includes(task.id) ? { ...task, ...change } : task) ?? null })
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

  /** A `sharp` one shows the same as the last, so that writing can be read. */
  showView(view: string | null, sharp?: boolean) {
    if (!this.ready) return
    if (view && sharp) {
      if (this.shownView) this.post({ type: "frame", picture: view, sharp: true })
      return
    }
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
