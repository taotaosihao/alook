import { SpeechCutter, type SpeechPiece } from "./speech-cutter"
import { MEETING_SAMPLE_RATE, type OpenTranscriber } from "./transcriber"

const REQUEST_LIMIT_MS = 60_000
const TRIES = 3
const RETRY_MS = 1_000
/** Missed pieces in a row before the service counts as gone. */
const GIVE_UP_AFTER = 5

export function toWav(sound: Uint8Array): Uint8Array<ArrayBuffer> {
  const file = new Uint8Array(44 + sound.length)
  const view = new DataView(file.buffer)
  const header: [at: number, value: string | number][] = [
    [0, "RIFF"], [4, 36 + sound.length], [8, "WAVE"],
    [12, "fmt "], [16, 16], [20, 1 | 1 << 16], [24, MEETING_SAMPLE_RATE], [28, MEETING_SAMPLE_RATE * 2], [32, 2 | 16 << 16],
    [36, "data"], [40, sound.length],
  ]
  for (const [at, value] of header) {
    if (typeof value === "number") view.setUint32(at, value, true)
    else file.set(new TextEncoder().encode(value), at)
  }
  file.set(sound, 44)
  return file
}

class Refused extends Error {}

/** Any service with the widely copied `POST /audio/transcriptions`, also one the owner runs. It gets one piece of speech at a time. */
export const openAudioUploads: OpenTranscriber = async (config, { language, terms }, events) => {
  const connection = crypto.randomUUID()
  const stopped = new AbortController()
  let pieces = 0
  let missedInARow = 0
  // One at a time, so a slow service cannot collect many open requests.
  let work = Promise.resolve()

  const ask = async (piece: SpeechPiece): Promise<string> => {
    const form = new FormData()
    form.set("file", new File([toWav(piece.sound)], "speech.wav", { type: "audio/wav" }))
    form.set("model", config.model)
    form.set("language", language.split("-")[0]!)
    form.set("response_format", "json")
    if (terms.length) form.set("prompt", terms.join(", "))
    for (const [name, value] of Object.entries(config.options)) form.set(name, String(value))
    const response = await fetch(config.url, {
      method: "POST", body: form, headers: config.key ? { Authorization: `Bearer ${config.key}` } : {},
      signal: AbortSignal.any([stopped.signal, AbortSignal.timeout(REQUEST_LIMIT_MS)]),
    })
    if (!response.ok) {
      await response.body?.cancel()
      const text = `service answered ${response.status}`
      throw response.status === 429 || response.status >= 500 ? new Error(text) : new Refused(text)
    }
    const answer: unknown = await response.json()
    const text = typeof answer === "object" && answer !== null && "text" in answer ? answer.text : undefined
    if (typeof text !== "string") throw new Refused("service answered without text")
    return text.trim()
  }

  const write = async (piece: SpeechPiece, id: string) => {
    for (let attempt = 1; !stopped.signal.aborted; attempt++) {
      try {
        const text = await ask(piece)
        missedInARow = 0
        if (text && !stopped.signal.aborted) events.words({ id, speaker: null, startMs: piece.startMs, endMs: piece.endMs, text, final: true })
        return
      } catch (error) {
        if (stopped.signal.aborted) return
        const refused = error instanceof Refused
        if (!refused && attempt < TRIES) { await new Promise((resolve) => { setTimeout(resolve, RETRY_MS * attempt) }); continue }
        events.missed(piece.startMs, piece.endMs)
        missedInARow += 1
        if (!refused && missedInARow < GIVE_UP_AFTER) return
        stopped.abort()
        events.lost(refused ? error.message : "service does not answer", !refused)
        return
      }
    }
  }

  const cutter = new SpeechCutter((piece) => {
    const id = `${connection}:${pieces++}`
    work = work.then(() => write(piece, id))
  })
  return {
    hear: (sound) => { if (!stopped.signal.aborted) cutter.push(sound) },
    finish: async () => { cutter.end(); await work; stopped.abort() },
    close: () => { stopped.abort() },
  }
}
