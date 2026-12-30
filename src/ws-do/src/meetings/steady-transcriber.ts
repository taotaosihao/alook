import { MEETING_BYTES_PER_MS, type HeardWords, type OpenSocket, type Transcriber, type TranscriberConfig, type TranscriberOptions } from "./transcriber"
import { abilitiesOf, openTranscriber } from "./transcribers"

const FIRST_WAIT_MS = 500
const LONGEST_WAIT_MS = 15_000
const KEPT_MS = 5 * 60_000
/** Services that want real time still take a short burst. */
const BURST_MS = 2_000

export interface SteadyEvents {
  /** Times count from the start of the recording, across lost connections. */
  words(words: HeardWords): void
  /** Sound that will not become words. */
  gap(startMs: number, endMs: number): void
  state(state: "listening" | "reconnecting" | "failed", reason?: string): void
}

/** Enough to go on with the same meeting later. */
export interface SteadyPosition { clockMs: number; connections?: number; resume?: string }

/** Words follow the sound within this time, so earlier silence was silence. */
const LIVE_LAG_MS = 5_000
const UPLOAD_LAG_MS = 60_000

/** One track of a meeting. It stays the same while connections to the service come and go. */
export class SteadyTranscriber {
  private current: Transcriber | undefined
  private resume: string | undefined
  private connections = 0
  private clockMs = 0
  private startedAtMs = 0
  private lastFinalMs = 0
  private unfinished = false
  private waiting: Uint8Array[] = []
  private waitingBytes = 0
  private waitMs = FIRST_WAIT_MS
  private timer: ReturnType<typeof setTimeout> | undefined
  private opening: Promise<void> | undefined
  private over = false

  constructor(
    private readonly config: TranscriberConfig,
    private readonly options: Omit<TranscriberOptions, "resume">,
    private readonly events: SteadyEvents,
    private readonly openSocket?: OpenSocket,
  ) {}

  start(from: SteadyPosition = { clockMs: 0 }): void {
    this.clockMs = this.startedAtMs = this.lastFinalMs = from.clockMs
    this.connections = from.connections ?? 0
    this.resume = from.resume
    this.connect()
  }

  get position(): SteadyPosition {
    const resume = this.current?.resume ?? this.resume
    return { clockMs: this.clockMs, connections: this.connections, ...(resume ? { resume } : {}) }
  }

  /** Where to go on if this one disappears without a word: nothing before it is missing, nothing after it was reported. */
  get settled(): SteadyPosition {
    const lag = this.waitingBytes / MEETING_BYTES_PER_MS + (abilitiesOf(this.config).live ? LIVE_LAG_MS : UPLOAD_LAG_MS)
    return { ...this.position, clockMs: this.unfinished ? this.lastFinalMs : Math.max(this.lastFinalMs, this.clockMs - lag) }
  }

  /** The sound up to here is lost. */
  skip(toMs: number): void {
    if (this.over || toMs <= this.clockMs) return
    // Sound that still waits here would get the wrong time, so it is given up too.
    this.shorten(0)
    const missing = toMs - this.clockMs
    this.events.gap(this.clockMs, toMs)
    this.clockMs = toMs
    // The service counts only what it hears, so all later times move.
    this.startedAtMs += missing
  }

  hear(sound: Uint8Array): void {
    if (this.over) return
    this.clockMs += sound.length / MEETING_BYTES_PER_MS
    if (this.current) { this.current.hear(sound); return }
    this.waiting.push(sound)
    this.waitingBytes += sound.length
    this.shorten(KEPT_MS)
  }

  /** Reconnects now. Used to test how a service continues. */
  drop(): void {
    const current = this.current
    if (!current) return
    this.lose(true)
    current.close()
  }

  async finish(): Promise<void> {
    if (this.over) return
    clearTimeout(this.timer)
    await this.opening
    this.over = true
    clearTimeout(this.timer)
    if (this.current) await this.current.finish()
    else this.shorten(0)
  }

  close(): void {
    this.over = true
    clearTimeout(this.timer)
    this.current?.close()
  }

  private connect(): void { this.opening = this.open().finally(() => { this.opening = undefined }) }

  private async open(): Promise<void> {
    const number = this.connections++
    const abilities = abilitiesOf(this.config)
    const continues = abilities.resumesSpeakers && this.resume !== undefined
    let opened: Transcriber | undefined
    try {
      opened = await openTranscriber(this.config, { ...this.options, ...(this.resume ? { resume: this.resume } : {}) }, {
        words: (words) => {
          if (number !== this.connections - 1) return
          const endMs = this.startedAtMs + words.endMs
          this.unfinished = !words.final
          if (words.final) this.lastFinalMs = Math.max(this.lastFinalMs, endMs)
          // Without continued numbers, voice 1 after a break may be someone else than voice 1 before it.
          const speaker = words.speaker === null || continues || number === 0 ? words.speaker : `${number}-${words.speaker}`
          this.events.words({ ...words, id: `${number}-${words.id}`, speaker, startMs: this.startedAtMs + words.startMs, endMs })
        },
        missed: (startMs, endMs) => { this.events.gap(this.startedAtMs + startMs, this.startedAtMs + endMs) },
        lost: (reason, retry) => { if (number === this.connections - 1) this.lose(retry, reason) },
      }, this.openSocket)
    } catch (error) {
      if (!this.over) this.again(error instanceof Error ? error.message : "connection failed")
      return
    }
    if (this.over) { opened.close(); return }
    this.shorten(abilities.maxSpeed > 1 ? KEPT_MS : BURST_MS)
    this.startedAtMs = this.clockMs - this.waitingBytes / MEETING_BYTES_PER_MS
    this.lastFinalMs = Math.max(this.lastFinalMs, this.startedAtMs)
    this.unfinished = false
    this.waitMs = FIRST_WAIT_MS
    this.current = opened
    for (const sound of this.waiting.splice(0)) opened.hear(sound)
    this.waitingBytes = 0
    this.events.state("listening")
  }

  private lose(retry: boolean, reason?: string): void {
    if (this.over || !this.current) return
    this.resume = this.current.resume ?? this.resume
    this.current = undefined
    if (this.unfinished) this.events.gap(this.lastFinalMs, this.clockMs)
    if (retry) { this.again(reason); return }
    this.over = true
    this.events.state("failed", reason)
  }

  private again(reason?: string): void {
    this.events.state("reconnecting", reason)
    this.timer = setTimeout(() => { this.connect() }, this.waitMs)
    this.waitMs = Math.min(this.waitMs * 2, LONGEST_WAIT_MS)
  }

  /** Lets go of the oldest waiting sound and says which stretch is missing. */
  private shorten(toMs: number): void {
    const endMs = this.clockMs
    const before = this.waitingBytes
    while (this.waitingBytes > toMs * MEETING_BYTES_PER_MS) this.waitingBytes -= this.waiting.shift()!.length
    if (before === this.waitingBytes) return
    this.events.gap(endMs - before / MEETING_BYTES_PER_MS, endMs - this.waitingBytes / MEETING_BYTES_PER_MS)
  }
}
