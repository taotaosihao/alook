import { toBase64 } from "../calls/provider-socket"
import type { HeardWords, OpenTranscriber } from "./transcriber"

const SIGNED_FOR_SECONDS = 24 * 60 * 60
const FINISH_LIMIT_MS = 10_000
const MAX_TERMS = 128
/** Trying again helps only when the service itself had a problem. */
const RETRY_CODES = new Set([4000, 4006, 4008, 4009, 5000, 5001, 5002])

interface Answer {
  code: number
  message?: string
  final?: number
  speaker_context_id?: string
  sentences?: { sentence_list?: Sentence[] }
}
interface Sentence { sentence: string; sentence_type: number; sentence_id: number; speaker_id: number; start_time: number; end_time: number }

const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)

async function signTencentAddress(url: string, parameters: Record<string, string>, secret: string): Promise<string> {
  const address = new URL(url)
  const names = Object.keys(parameters).sort()
  const plain = `${address.host}${address.pathname}?${names.map((name) => `${name}=${parameters[name]}`).join("&")}`
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"])
  const signature = toBase64(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(plain))))
  return `${address.origin}${address.pathname}?${names.map((name) => `${name}=${encode(parameters[name]!)}`).join("&")}&signature=${encode(signature)}`
}

/** Tencent Cloud realtime recognition V2 with speakers. The url ends with the account's AppID, the key is `SecretId:SecretKey`. */
export const openTencentRealtime: OpenTranscriber = async (config, { terms, resume }, events, openSocket) => {
  const [secretId, secretKey] = config.key.split(":")
  if (!secretId || !secretKey) throw new Error(`The key of ${config.id} must be SecretId:SecretKey`)
  const connection = crypto.randomUUID()
  const now = Math.floor(Date.now() / 1_000)
  const words = terms.map((term) => term.replace(/[,|]/g, " ").trim()).filter(Boolean).slice(0, MAX_TERMS)
  const parameters: Record<string, string> = {
    voice_format: "1", needvad: "1", enable_speaker_context: "1",
    ...(resume ? { speaker_context_id: resume } : {}),
    ...(words.length ? { hotword_list: words.map((word) => `${word}|10`).join(",") } : {}),
    ...Object.fromEntries(Object.entries(config.options).map(([name, value]) => [name, String(value)])),
    secretid: secretId, timestamp: String(now), expired: String(now + SIGNED_FOR_SECONDS), nonce: String(1 + crypto.getRandomValues(new Uint32Array(1))[0]! % 999_999_999),
    engine_model_type: config.model, voice_id: connection,
  }
  const socket = await openSocket(await signTencentAddress(config.url, parameters, secretKey), {})
  let closing = false
  let context = resume
  let finished: () => void = () => {}
  const allArrived = new Promise<void>((resolve) => { finished = resolve })
  const lose = (reason: string, retry: boolean) => {
    if (closing) return
    closing = true
    finished()
    socket.close(1000)
    events.lost(reason, retry)
  }
  socket.addEventListener("close", () => { lose("connection closed", true) })
  socket.addEventListener("error", () => { lose("connection failed", true) })
  socket.addEventListener("message", ({ data }) => {
    if (typeof data !== "string" || closing) return
    let answer: Answer
    try { answer = JSON.parse(data) as Answer } catch { return }
    // The message can repeat request details, so only the code is passed on.
    if (answer.code !== 0) { lose(`service error ${answer.code}`, RETRY_CODES.has(answer.code)); return }
    context = answer.speaker_context_id || context
    for (const sentence of answer.sentences?.sentence_list ?? []) {
      if (!sentence.sentence) continue
      const heard: HeardWords = {
        id: `${connection}:${sentence.sentence_id}`,
        speaker: sentence.speaker_id >= 0 ? String(sentence.speaker_id) : null,
        startMs: sentence.start_time, endMs: sentence.end_time, text: sentence.sentence, final: sentence.sentence_type === 1,
      }
      events.words(heard)
    }
    if (answer.final === 1) finished()
  })
  return {
    get resume() { return context },
    hear: (sound) => { if (!closing) socket.send(sound) },
    finish: async () => {
      if (closing) return
      socket.send(JSON.stringify({ type: "end" }))
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([allArrived, new Promise((resolve) => { timer = setTimeout(resolve, FINISH_LIMIT_MS) })])
      clearTimeout(timer)
      if (!closing) { closing = true; socket.close(1000) }
    },
    close: () => {
      if (closing) return
      closing = true
      finished()
      socket.close(1000)
    },
  }
}
