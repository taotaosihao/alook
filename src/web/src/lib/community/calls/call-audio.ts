import { CALL_SAMPLE_RATE } from "@alook/shared/call-live"

const START_DELAY_S = 0.06
const REPORT_INTERVAL_MS = 200

export type CallAudioEvents = {
  onSound: (sound: ArrayBuffer) => void
  onPlaying: (playing: boolean) => void
  onPlayed: (id: number, ms: number) => void
  /** Everything there was of a piece has been played. */
  onSpoken: (id: number) => void
}

export type CallAudio = {
  /** Rejects when the microphone may not or cannot be used. Playing still works then. */
  openMicrophone: () => Promise<void>
  setMuted: (muted: boolean) => void
  play: (id: number, sound: ArrayBuffer) => void
  /** No more sound follows for this piece. */
  finish: (id: number) => void
  clear: (after?: number) => void
  resume: () => void
  close: () => void
}

type Part = { source: AudioBufferSourceNode; startsAt: number; seconds: number }
type Piece = { parts: Part[]; finished: boolean }

/** The microphone and the loudspeaker of a call, in one place so the browser can cancel the echo between them. */
export async function openCallAudio(events: CallAudioEvents): Promise<CallAudio> {
  const context = new AudioContext({ latencyHint: "interactive" })
  let recorder: AudioWorkletNode
  try {
    await context.audioWorklet.addModule("/call-microphone.js")
    recorder = new AudioWorkletNode(context, "call-microphone", { numberOfInputs: 1, numberOfOutputs: 1, processorOptions: { rate: CALL_SAMPLE_RATE } })
    const silent = new GainNode(context, { gain: 0 })
    recorder.connect(silent).connect(context.destination)
  } catch (error) {
    void context.close()
    throw error
  }
  let muted = false
  let closed = false
  let microphone: MediaStream | null = null
  let nextAt = 0
  let playing = false
  const pieces = new Map<number, Piece>()
  recorder.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => { events.onSound(muted ? new ArrayBuffer(data.byteLength) : data) }

  const playedMs = ({ parts }: Piece) => 1_000 * parts.reduce((total, { startsAt, seconds }) => total + Math.max(0, Math.min(seconds, context.currentTime - startsAt)), 0)

  function check() {
    for (const [id, piece] of pieces) {
      const done = piece.parts.every(({ startsAt, seconds }) => context.currentTime >= startsAt + seconds)
      if (done && piece.finished) {
        pieces.delete(id)
        events.onSpoken(id)
      } else if (piece.parts.some(({ startsAt }) => context.currentTime > startsAt)) events.onPlayed(id, playedMs(piece))
    }
    const now = context.currentTime < nextAt
    if (now !== playing) {
      playing = now
      events.onPlaying(now)
    }
  }
  const reporter = setInterval(check, REPORT_INTERVAL_MS)
  void context.resume()

  return {
    async openMicrophone() {
      if (microphone?.active) return
      const opened = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false })
      if (closed) {
        for (const track of opened.getTracks()) track.stop()
        return
      }
      microphone = opened
      context.createMediaStreamSource(opened).connect(recorder)
    },
    setMuted(next) { muted = next },
    play(id, sound) {
      const samples = new Int16Array(sound)
      if (closed || samples.length === 0) return
      const buffer = context.createBuffer(1, samples.length, CALL_SAMPLE_RATE)
      const channel = buffer.getChannelData(0)
      for (let index = 0; index < samples.length; index += 1) channel[index] = samples[index]! / 32_768
      const source = new AudioBufferSourceNode(context, { buffer })
      source.connect(context.destination)
      source.onended = check
      const startsAt = nextAt > context.currentTime ? nextAt : context.currentTime + START_DELAY_S
      source.start(startsAt)
      nextAt = startsAt + buffer.duration
      const piece = pieces.get(id) ?? { parts: [], finished: false }
      piece.parts.push({ source, startsAt, seconds: buffer.duration })
      // The sound of a live model has no pieces, so its past must not pile up.
      if (piece.parts.length > 200) piece.parts.splice(0, 100)
      pieces.set(id, piece)
      check()
    },
    finish(id) {
      const piece = pieces.get(id)
      if (piece) piece.finished = true
      else events.onSpoken(id)
      check()
    },
    clear(after) {
      nextAt = 0
      for (const [id, piece] of pieces) {
        if (after === undefined || id > after) {
          pieces.delete(id)
          for (const { source } of piece.parts) {
            source.onended = null
            source.stop()
          }
        } else nextAt = Math.max(nextAt, ...piece.parts.map(({ startsAt, seconds }) => startsAt + seconds))
      }
      check()
    },
    resume() { void context.resume() },
    close() {
      closed = true
      clearInterval(reporter)
      recorder.port.onmessage = null
      for (const track of microphone?.getTracks() ?? []) track.stop()
      void context.close()
    },
  }
}
