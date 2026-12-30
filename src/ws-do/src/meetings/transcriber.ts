/** Sound for every service: mono 16-bit little-endian PCM at this rate. */
export const MEETING_SAMPLE_RATE = 16_000
export const MEETING_BYTES_PER_MS = MEETING_SAMPLE_RATE * 2 / 1_000

/** How a service is spoken to. A service that speaks one of these needs settings only, no code. */
export type TranscriberKind = "tencent-realtime" | "openai-audio"

export interface TranscriberConfig {
  readonly id: string
  readonly kind: TranscriberKind
  readonly url: string
  readonly model: string
  /** Passed on to the service as they are. */
  readonly options: Readonly<Record<string, string | number | boolean>>
  readonly key: string
}

/** One stretch of speech. The same `id` comes again until it is final. Times count from the start of this connection. */
export interface HeardWords {
  readonly id: string
  /** A voice within this meeting, not a person. Null while the service does not know. */
  readonly speaker: string | null
  readonly startMs: number
  readonly endMs: number
  readonly text: string
  readonly final: boolean
}

export interface TranscriberAbilities {
  /** Shows words while someone is still talking. */
  readonly live: boolean
  readonly speakers: boolean
  /** Continues the speaker numbers after a lost connection. */
  readonly resumesSpeakers: boolean
  /** How much faster than real time missed sound may be sent. */
  readonly maxSpeed: number
}

export interface TranscriberEvents {
  words(words: HeardWords): void
  /** This stretch could not be turned into words. */
  missed(startMs: number, endMs: number): void
  /** The connection is gone. `retry` is false when another try would fail the same way. */
  lost(reason: string, retry: boolean): void
}

export interface TranscriberOptions {
  readonly language: string
  /** Names and words the service may not know. */
  readonly terms: readonly string[]
  /** From an earlier connection of the same meeting and track. */
  readonly resume?: string
}

export interface Transcriber {
  hear(sound: Uint8Array): void
  /** No more sound comes. Settles when all words have arrived. */
  finish(): Promise<void>
  close(): void
  /** Pass this to the next connection to keep the speaker numbers. */
  readonly resume?: string
}

export type OpenSocket = (address: string, headers: Record<string, string>) => Promise<Pick<WebSocket, "addEventListener" | "send" | "close">>
export type OpenTranscriber = (config: TranscriberConfig, options: TranscriberOptions, events: TranscriberEvents, openSocket: OpenSocket) => Promise<Transcriber>
