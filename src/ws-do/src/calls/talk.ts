import type { CallBot, CallClientMessage, CallServerMessage, CallTask } from "@alook/shared/call-live"
import type { CallDecision, CallDecisionRequest } from "@alook/shared/call-model"
import type { CallTurn } from "@alook/shared/call-quick"
import type { CallLanguage } from "@alook/shared/call-text"

export type TalkMessage = Exclude<CallClientMessage, { type: "start" | "finish" | "pause" | "found" | "voice" | "cut_in" }>

/** The part of a call that hears, answers at once and speaks. */
export type CallTalk = {
  hear: (sound: Uint8Array) => void
  receive: (message: TalkMessage) => void
  /** Somebody waits to be told of something, so silence does not mean that they have left. */
  isWatching?: () => boolean
  close: () => void
}

type AskQuickly = (text: string, history: CallTurn[], pictures: string[], signal: AbortSignal) => Promise<ReadableStream<Uint8Array> | null>

export type TalkOptions = {
  language: CallLanguage
  history: CallTurn[]
  /** What the owner lets calls know about them. */
  memory?: string
  /** The caller's time zone. */
  zone?: string
  /** What the session before was watching for. */
  watch?: string
  /** Who can get a request, the bot of this call first. */
  bots?: CallBot[]
  /** Whether requests can go out as `passed`. An older page only knows its own bot and `answered`. */
  passes?: boolean
  /** What they were given already. */
  open?: CallTask[]
  /** Whether the page tells how far they are. Otherwise nobody knows whether they have begun. */
  states?: boolean
  send: (message: CallServerMessage) => void
  sendSound: (id: number, sound: Uint8Array) => void
  /** Null when no quick model is set up: then only the bot answers. */
  quick: AskQuickly | null
  decide: (request: CallDecisionRequest) => Promise<CallDecision>
  onLost: () => void
}

const leads = {
  "zh-CN": {
    CORRECT: { say: "刚才说得不对，", unless: /^(?:等等|不对|刚才|更正|说错|抱歉|纠正)/ },
    EARLIER: { say: "说回刚才，", unless: /^(?:对了|刚才|说回|之前|另外)/ },
  },
  "en-US": {
    CORRECT: { say: "Wait, that wasn’t right. ", unless: /^(?:wait|actually|sorry|correction|no\b)/i },
    EARLIER: { say: "About earlier: ", unless: /^(?:oh|by the way|about|earlier|also)\b/i },
  },
}

/** Lets a slow result join the talk the way a person would bring it up. */
export function leadIn(decision: CallDecision, text: string, language: CallLanguage): string {
  if (decision !== "CORRECT" && decision !== "EARLIER") return text
  const lead = leads[language][decision]
  return lead.unless.test(text) ? text : lead.say + text
}

export async function readText(stream: ReadableStream<Uint8Array>, onText: (text: string) => void): Promise<void> {
  const decoder = new TextDecoder()
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    onText(decoder.decode(value, { stream: true }))
  }
}
