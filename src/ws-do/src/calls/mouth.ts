import { CALL_SAMPLE_RATE } from "@alook/shared/call-live"
import { speechLanguage, type CallLanguage } from "@alook/shared/call-text"
import { fromBase64, openProviderSocket } from "./provider-socket"
import type { Voice } from "./talk-flow"

const API_VERSION = "2026-08-14"
const FIRST_SOUND_LIMIT_MS = 5_000

export type MouthConfig = { url: string; key: string; model: string; voice: string }
type MouthEvents = { sound: (id: number, sound: Uint8Array) => void; made: (id: number) => void; failed: (ids: number[]) => void }
type Line = { id: number; text: string; context: string }
type SoundMessage = { type: "chunk"; data: string; context_id: string } | { type: "done" | "error"; context_id?: string }

/** Cartesia Sonic: reads one piece after another, so their sound never mixes. */
export function createMouth(config: MouthConfig, language: CallLanguage, events: MouthEvents): Voice & { close: () => void } {
  let waiting: Line[] = []
  let current: Line | null = null
  let connection: Promise<WebSocket> | null = null
  let limit: ReturnType<typeof setTimeout> | undefined
  let closed = false

  function fail() {
    clearTimeout(limit)
    const ids = [...current ? [current] : [], ...waiting].map(({ id }) => id)
    current = null
    waiting = []
    if (ids.length > 0 && !closed) events.failed(ids)
  }

  function connect() {
    const opening = openProviderSocket(`${config.url}?cartesia_version=${API_VERSION}`, { "X-API-Key": config.key }).then((socket) => {
      const lose = () => {
        if (connection !== opening) return
        connection = null
        fail()
      }
      socket.addEventListener("close", lose)
      socket.addEventListener("error", lose)
      socket.addEventListener("message", ({ data }) => {
        if (typeof data !== "string") return
        const message = JSON.parse(data) as SoundMessage
        if (!current || (message.context_id !== undefined && message.context_id !== current.context)) return
        if (message.type === "chunk") {
          clearTimeout(limit)
          events.sound(current.id, fromBase64(message.data))
        } else if (message.type === "done") {
          const { id } = current
          current = null
          events.made(id)
          void next()
        } else if (message.type === "error") fail()
      })
      return socket
    })
    return opening
  }

  async function next() {
    if (current || closed) return
    const line = waiting.shift()
    if (!line) return
    current = line
    clearTimeout(limit)
    limit = setTimeout(fail, FIRST_SOUND_LIMIT_MS)
    try {
      const socket = await (connection ??= connect())
      if (current !== line) return
      socket.send(JSON.stringify({
        model_id: config.model,
        transcript: line.text,
        voice: config.voice,
        language: speechLanguage(line.text, language) === "zh-CN" ? "zh" : "en",
        context_id: line.context,
        output_format: { container: "raw", encoding: "pcm_s16le", sample_rate: CALL_SAMPLE_RATE },
        continue: false,
      }))
    } catch {
      connection = null
      if (current === line) fail()
    }
  }

  return {
    speak(id, text) {
      waiting.push({ id, text, context: crypto.randomUUID() })
      void next()
    },
    cancel(after) {
      waiting = after === undefined ? [] : waiting.filter(({ id }) => id <= after)
      if (!current || (after !== undefined && current.id <= after)) return
      const { context } = current
      current = null
      clearTimeout(limit)
      void connection?.then((socket) => { socket.send(JSON.stringify({ context_id: context, cancel: true })) }).catch(() => undefined)
      void next()
    },
    close() {
      closed = true
      clearTimeout(limit)
      void connection?.then((socket) => { socket.close(1000) }).catch(() => undefined)
    },
  }
}
