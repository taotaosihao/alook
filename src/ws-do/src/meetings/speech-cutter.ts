import { MEETING_BYTES_PER_MS } from "./transcriber"

const FRAME_MS = 20
const FRAME_BYTES = FRAME_MS * MEETING_BYTES_PER_MS
const PAUSE_MS = 700
const LEAD_MS = 200
const MIN_SPEECH_MS = 200
const MAX_PIECE_MS = 20_000
const QUIETEST = 120
const LOUDER_THAN_ROOM = 2.5
/** Slow enough that a minute without a pause still counts as speech. */
const ROOM_RISES = 0.0002

export interface SpeechPiece { startMs: number; endMs: number; sound: Uint8Array }

/** Cuts a long recording at pauses, for services that take one file at a time. Silence is left out. */
export class SpeechCutter {
  private rest = new Uint8Array(0)
  private frames: Uint8Array[] = []
  private clockMs = 0
  private speechMs = 0
  private silenceMs = 0
  private room = QUIETEST

  constructor(private readonly cut: (piece: SpeechPiece) => void) {}

  push(sound: Uint8Array): void {
    const all = new Uint8Array(this.rest.length + sound.length)
    all.set(this.rest)
    all.set(sound, this.rest.length)
    let at = 0
    for (; at + FRAME_BYTES <= all.length; at += FRAME_BYTES) this.take(all.slice(at, at + FRAME_BYTES))
    this.rest = all.slice(at)
  }

  end(): void { this.emit() }

  private take(frame: Uint8Array): void {
    const view = new DataView(frame.buffer)
    let sum = 0
    for (let at = 0; at < frame.length; at += 2) sum += view.getInt16(at, true) ** 2
    const loudness = Math.sqrt(sum / (frame.length / 2))
    const speech = loudness > Math.max(QUIETEST, this.room * LOUDER_THAN_ROOM)
    // Follows a quieter room at once and a louder one slowly, so that speech does not count as the room.
    this.room = loudness < this.room ? loudness : this.room + (loudness - this.room) * ROOM_RISES
    this.frames.push(frame)
    this.clockMs += FRAME_MS
    if (speech) { this.speechMs += FRAME_MS; this.silenceMs = 0 } else this.silenceMs += FRAME_MS
    if (!this.speechMs) {
      if (this.frames.length > LEAD_MS / FRAME_MS) this.frames.shift()
    } else if (this.silenceMs >= PAUSE_MS || this.frames.length * FRAME_MS >= MAX_PIECE_MS) this.emit()
  }

  private emit(): void {
    const frames = this.frames
    const enough = this.speechMs >= MIN_SPEECH_MS
    this.frames = []
    this.speechMs = 0
    this.silenceMs = 0
    if (!enough) return
    const sound = new Uint8Array(frames.length * FRAME_BYTES)
    frames.forEach((frame, index) => { sound.set(frame, index * FRAME_BYTES) })
    this.cut({ startMs: this.clockMs - frames.length * FRAME_MS, endMs: this.clockMs, sound })
  }
}
