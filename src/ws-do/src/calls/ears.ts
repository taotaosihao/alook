import { CALL_SAMPLE_RATE } from "@alook/shared/call-live"
import type { CallLanguage } from "@alook/shared/call-text"
import { openProviderSocket } from "./provider-socket"

const PROBABLY_DONE_CONFIDENCE = "0.4"

export type Hearing = {
  heard: (text: string) => void
  probablyDone: (text: string) => void
  goesOn: () => void
  done: (text: string) => void
}

type TurnInfo = { type: "TurnInfo"; event: "Update" | "StartOfTurn" | "EagerEndOfTurn" | "TurnResumed" | "EndOfTurn"; transcript: string }

/** Deepgram Flux: turns sound into words and says when the caller is probably, and then really, finished. */
export async function openEars(config: { url: string; key: string; model: string }, language: CallLanguage, hearing: Hearing, onLost: () => void) {
  const url = new URL(config.url)
  const settings = { model: config.model, encoding: "linear16", sample_rate: String(CALL_SAMPLE_RATE), eager_eot_threshold: PROBABLY_DONE_CONFIDENCE, mip_opt_out: "true" }
  for (const [name, value] of Object.entries(settings)) url.searchParams.set(name, value)
  for (const hint of new Set([language, "en"])) url.searchParams.append("language_hint", hint === "en-US" ? "en" : hint)
  const socket = await openProviderSocket(url.href, { Authorization: `Token ${config.key}` })
  let closing = false
  const lose = () => { if (!closing) { closing = true; onLost() } }
  socket.addEventListener("close", lose)
  socket.addEventListener("error", lose)
  socket.addEventListener("message", ({ data }) => {
    if (typeof data !== "string") return
    const message = JSON.parse(data) as TurnInfo | { type: "Error" | "Connected" }
    if (message.type === "Error") lose()
    if (message.type !== "TurnInfo") return
    if (message.event === "EndOfTurn") hearing.done(message.transcript)
    else if (message.event === "EagerEndOfTurn") hearing.probablyDone(message.transcript)
    else {
      if (message.event === "TurnResumed") hearing.goesOn()
      hearing.heard(message.transcript)
    }
  })
  return {
    hear: (sound: Uint8Array) => { if (!closing) socket.send(sound) },
    close: () => {
      if (closing) return
      closing = true
      socket.send(JSON.stringify({ type: "CloseStream" }))
      socket.close(1000)
    },
  }
}
