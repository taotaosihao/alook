import { openProviderSocket } from "../calls/provider-socket"
import { openAudioUploads } from "./openai-audio"
import { openTencentRealtime } from "./tencent-realtime"
import type { OpenSocket, OpenTranscriber, Transcriber, TranscriberAbilities, TranscriberConfig, TranscriberEvents, TranscriberKind, TranscriberOptions } from "./transcriber"

const KINDS = {
  "tencent-realtime": {
    abilities: { live: true, speakers: true, resumesSpeakers: true, maxSpeed: 1 },
    open: openTencentRealtime,
  },
  "openai-audio": {
    abilities: { live: false, speakers: false, resumesSpeakers: false, maxSpeed: Infinity },
    open: openAudioUploads,
  },
} satisfies Record<TranscriberKind, { abilities: TranscriberAbilities; open: OpenTranscriber }>

export const abilitiesOf = (config: Pick<TranscriberConfig, "kind">): TranscriberAbilities => KINDS[config.kind].abilities

export function openTranscriber(config: TranscriberConfig, options: TranscriberOptions, events: TranscriberEvents, openSocket: OpenSocket = openProviderSocket): Promise<Transcriber> {
  return KINDS[config.kind].open(config, options, events, openSocket)
}

const ID = /^[a-z0-9][a-z0-9-]{0,31}$/
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * Reads the services this server may use. The first one is the default unless MEETING_TRANSCRIBER_DEFAULT names another.
 * A mistake is reported instead of silently using a different service.
 */
export function readTranscribers(settings: Readonly<Record<string, unknown>>): TranscriberConfig[] {
  const text = settings.MEETING_TRANSCRIBERS
  if (typeof text !== "string" || !text.trim()) return []
  let listed: unknown
  try { listed = JSON.parse(text) } catch { throw new Error("MEETING_TRANSCRIBERS is not valid JSON") }
  if (!Array.isArray(listed)) throw new Error("MEETING_TRANSCRIBERS must be a list")
  const configs = listed.map((entry: unknown, index): TranscriberConfig => {
    const at = `MEETING_TRANSCRIBERS[${index}]`
    if (!isRecord(entry)) throw new Error(`${at} must be an object`)
    const { id, kind, url, model = "", options = {} } = entry
    if (typeof id !== "string" || !ID.test(id)) throw new Error(`${at}.id must use small letters, digits and hyphens`)
    if ("key" in entry) throw new Error(`${at} must not contain the key; put it in ${keyName(id)}`)
    if (typeof kind !== "string" || !Object.hasOwn(KINDS, kind)) throw new Error(`${at}.kind must be one of: ${Object.keys(KINDS).join(", ")}`)
    if (typeof url !== "string" || !/^(?:https?|wss?):\/\//.test(url)) throw new Error(`${at}.url must be a web address`)
    if (typeof model !== "string") throw new Error(`${at}.model must be text`)
    if (!isRecord(options) || Object.values(options).some((value) => !["string", "number", "boolean"].includes(typeof value))) throw new Error(`${at}.options must hold text, numbers or true/false`)
    const key = settings[keyName(id)]
    return { id, kind: kind as TranscriberKind, url, model, options: options as TranscriberConfig["options"], key: typeof key === "string" ? key.trim() : "" }
  })
  if (new Set(configs.map(({ id }) => id)).size !== configs.length) throw new Error("MEETING_TRANSCRIBERS uses an id twice")
  const first = settings.MEETING_TRANSCRIBER_DEFAULT
  if (typeof first !== "string" || !first.trim()) return configs
  const chosen = configs.find(({ id }) => id === first.trim())
  if (!chosen) throw new Error("MEETING_TRANSCRIBER_DEFAULT is not in MEETING_TRANSCRIBERS")
  return [chosen, ...configs.filter((config) => config !== chosen)]
}

const keyName = (id: string) => `MEETING_TRANSCRIBER_KEY_${id.toUpperCase().replaceAll("-", "_")}`
