import { CALL_SAMPLE_RATE } from "@alook/shared/call-live"

const START_DELAY_S = 0.06
const REPORT_INTERVAL_MS = 200
/** Louder than a quiet room, as the mean of 16-bit samples. */
const VOICE_LEVEL = 500
/** So many of the last pieces of the microphone's sound, 80 ms each, make a voice; after so many quiet ones it is over. */
const VOICED_OF = [3, 4] as const
const QUIET_AFTER = 5
/** By then the model has stopped if it was spoken to. What is still heard is a television or the street, and stays unheeded until it is over. */
const LOWERED_AT_MOST = 25
/** How loud the call stays while the caller speaks. Not silent: a “嗯” does not end a line, and the model needs a second to tell. */
const LOWERED = 0.2
const TURN_DOWN_S = 0.03
const TURN_UP_S = 0.15

type NativeCallBridge = { postMessage: (message: string) => void }

function setNativeMediaVolume(on: boolean) {
  if (typeof window === "undefined") return
  const bridge = (window as Window & { alookCallSpeech?: NativeCallBridge }).alookCallSpeech
  if (!bridge) return
  try {
    bridge.postMessage(JSON.stringify({ type: "media-volume", on }))
  } catch { /* Non-fatal if the native bridge closed while tearing down. */ }
}

const isVoice = (sound: Int16Array) => sound.reduce((sum, sample) => sum + Math.abs(sample), 0) > VOICE_LEVEL * sound.length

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
  const loudness = new GainNode(context)
  loudness.connect(context.destination)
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
  let heard: boolean[] = []
  let lowered = false
  /** For how many pieces there has been a voice. */
  let voicedFor = 0
  /** The caller is never talked over, even before the model has noticed that they speak. */
  function lower(voiced: boolean) {
    heard = [...heard, voiced].slice(-QUIET_AFTER)
    voicedFor = heard.includes(true) ? voicedFor + 1 : 0
    const next = voicedFor <= LOWERED_AT_MOST && (lowered ? voicedFor > 0 : playing && heard.slice(-VOICED_OF[1]).filter(Boolean).length >= VOICED_OF[0])
    if (next === lowered) return
    lowered = next
    loudness.gain.setTargetAtTime(next ? LOWERED : 1, context.currentTime, next ? TURN_DOWN_S : TURN_UP_S)
  }
  recorder.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
    lower(!muted && isVoice(new Int16Array(data)))
    events.onSound(muted ? new ArrayBuffer(data.byteLength) : data)
  }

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
  setNativeMediaVolume(true)
  const releaseNativeVolume = () => { setNativeMediaVolume(false) }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("pagehide", releaseNativeVolume)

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
      source.connect(loudness)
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
      if (closed) return
      closed = true
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") window.removeEventListener("pagehide", releaseNativeVolume)
      setNativeMediaVolume(false)
      clearInterval(reporter)
      recorder.port.onmessage = null
      for (const track of microphone?.getTracks() ?? []) track.stop()
      void context.close()
    },
  }
}
