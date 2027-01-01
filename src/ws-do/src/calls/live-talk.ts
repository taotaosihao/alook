import { CALL_SAMPLE_RATE } from "@alook/shared/call-live"
import { CALL_QUICK_MAX_PICTURES, CALL_QUICK_MAX_TEXT, CALL_QUICK_MAX_TURNS, knownBefore, type CallTurn } from "@alook/shared/call-quick"
import { toSpokenText } from "@alook/shared/call-text"
import { fromBase64, openProviderSocket, toBase64 } from "./provider-socket"
import { leadIn, readText, type CallTalk, type TalkOptions } from "./talk"

/** One append takes up to 500 tokens. */
const MAX_APPEND = 400
/** Words can arrive a moment after the live model has already handed the task over. */
const LATE_WORDS_MS = 400
const START_LIMIT_MS = 8_000
const QUIET_PEAK = 64
const PAUSE_KEPT_BYTES = CALL_SAMPLE_RATE * 2 * 0.6
const SOUND_ID = 0

export type LiveConfig = { url: string; key: string; model: string; voice?: string }
type LiveEvent =
  | { type: "session.started" | "session.closed" }
  | { type: "error"; error?: { message?: string } }
  | { type: "session.output_audio.delta" | "session.input_transcript.delta" | "session.output_transcript.delta"; delta: string }
  | { type: "session.delegation.created"; delegation: { id: string; task?: string } }

function instructions(botName: string, history: readonly CallTurn[], memory?: string) {
  return [
    `You are ${botName}, on a live call. Speak the caller's language, briefly and naturally.`,
    "Answer small talk and simple questions yourself.",
    "Delegate anything that has to be looked up, worked out, checked or done, and anything about what the caller shows you: you cannot see it. While that runs, say in a few words that you are on it. Never guess its result and never claim it is done.",
    "When a result arrives, tell the caller in one or two sentences. If it contradicts what you said before, say so plainly.",
    ...knownBefore(memory),
    ...(history.length > 0 ? ["The talk so far:", ...history.map(({ role, text }) => `${role === "user" ? "Caller" : "You"}: ${text}`)] : []),
  ].join("\n")
}

function isQuiet(sound: Uint8Array) {
  const samples = new DataView(sound.buffer, sound.byteOffset, sound.byteLength)
  for (let at = 0; at + 1 < sound.byteLength; at += 2) if (Math.abs(samples.getInt16(at, true)) > QUIET_PEAK) return false
  return true
}

/** GPT-Live, or Sophon, which speaks the same protocol: one model hears and speaks, and hands real work to the bot. */
export async function openLiveTalk(config: LiveConfig, botName: string, options: TalkOptions): Promise<CallTalk> {
  const { language, send } = options
  const talk: CallTurn[] = [...options.history]
  let views: string[] = []
  let askedView: string | undefined
  let delegation: string | null = null
  let handedOver = 0
  let quietBytes = 0
  let hearing = ""
  let speaking = ""
  let closing = false
  const stop = new AbortController()

  const socket = await openProviderSocket(config.url, { Authorization: `Bearer ${config.key}` })
  const post = (message: Record<string, unknown>) => { if (!closing) socket.send(JSON.stringify(message)) }

  function lose() {
    if (closing) return
    closing = true
    stop.abort()
    options.onLost()
  }

  function add(role: CallTurn["role"], text: string) {
    const last = talk.at(-1)
    if (last?.role === role && talk.length > handedOver) last.text += text
    else talk.push({ role, text })
    return talk.at(-1)!.text.trim()
  }

  const history = () => talk.filter(({ text }) => text.trim()).slice(-CALL_QUICK_MAX_TURNS).map(({ role, text }) => ({ role, text: text.trim().slice(-CALL_QUICK_MAX_TEXT) }))

  function tell(type: "session.commentary.append" | "session.thinking.append", text: string) {
    for (let start = 0; start < text.length; start += MAX_APPEND) post({ type, delegation_id: delegation, content: text.slice(start, start + MAX_APPEND) })
  }

  /** The live model gets no picture here, so the quick model looks for it. */
  async function look(text: string) {
    if (!options.quick || views.length === 0) return ""
    let seen = ""
    try {
      const answer = await options.quick(text, history(), views, stop.signal)
      if (answer) await readText(answer, (piece) => { seen += piece })
    } catch {
      return ""
    }
    if (seen) tell("session.commentary.append", seen)
    return seen
  }

  async function handOver(id: string, task: string | undefined) {
    delegation = id
    askedView = views.at(-1)
    await new Promise((resolve) => { setTimeout(resolve, LATE_WORDS_MS) })
    if (closing) return
    const fresh = talk.slice(handedOver)
    handedOver = talk.length
    const words = (role: CallTurn["role"]) => fresh.filter((turn) => turn.role === role).map(({ text }) => text.trim()).join(" ").trim()
    const text = (words("user") || task?.trim() || talk.filter(({ role }) => role === "user").at(-1)?.text.trim() || "").slice(-CALL_QUICK_MAX_TEXT)
    if (!text) return
    send({ type: "asked", text })
    const seen = await look(text)
    if (!closing) send({ type: "answered", text, quick: `${words("assistant")} ${seen}`.trim().slice(0, CALL_QUICK_MAX_TEXT) })
  }

  async function bringUp(text: string) {
    const now = views.at(-1)
    const decision = await options.decide({ history: history(), reply: text, pictures: askedView && now && askedView !== now ? { then: askedView, now } : null })
    const spoken = toSpokenText(text, language === "zh-CN" ? "代码在聊天里。" : "The code is in the chat.")
    if (decision === "SKIP") tell("session.thinking.append", spoken)
    else tell("session.commentary.append", leadIn(decision, spoken, language))
  }

  let started: () => void = () => undefined
  let refused: (reason: Error) => void = () => undefined
  const ready = new Promise<void>((resolve, reject) => { started = resolve; refused = reject })
  const limit = setTimeout(() => { refused(new Error("live model did not start")) }, START_LIMIT_MS)
  const drop = () => { refused(new Error("live model closed")); lose() }
  socket.addEventListener("close", drop)
  socket.addEventListener("error", drop)
  socket.addEventListener("message", ({ data }) => {
    if (typeof data !== "string") return
    const event = JSON.parse(data) as LiveEvent
    if (event.type === "session.started") started()
    else if (event.type === "error") refused(new Error(event.error?.message ?? "live model error"))
    else if (event.type === "session.output_audio.delta") {
      const sound = fromBase64(event.delta)
      quietBytes = isQuiet(sound) ? quietBytes + sound.byteLength : 0
      if (quietBytes <= PAUSE_KEPT_BYTES) options.sendSound(SOUND_ID, sound)
    } else if (event.type === "session.input_transcript.delta") {
      add("user", event.delta)
      speaking = ""
      hearing += event.delta
      send({ type: "hearing", text: hearing.trim() })
    } else if (event.type === "session.output_transcript.delta") {
      add("assistant", event.delta)
      hearing = ""
      speaking += event.delta
      send({ type: "hearing", text: "" })
      send({ type: "quick", text: speaking.trim() })
    } else if (event.type === "session.delegation.created") {
      void handOver(event.delegation.id, event.delegation.task)
    }
  })
  socket.send(JSON.stringify({
    type: "session.start",
    session: {
      model: config.model,
      instructions: instructions(botName, options.history, options.memory),
      ...(config.voice ? { audio: { output: { voice: config.voice } } } : {}),
      delegation: { type: "client" },
    },
  }))
  try {
    await ready
  } catch (error) {
    closing = true
    socket.close(1000)
    throw error
  } finally {
    clearTimeout(limit)
  }

  return {
    hear: (sound) => { post({ type: "session.input_audio.append", audio: toBase64(sound) }) },
    receive(message) {
      if (message.type === "reply") {
        void bringUp(message.text)
        if (message.id) send({ type: "told", id: message.id })
      }
      else if (message.type === "frame") views = [...views, message.picture].slice(-CALL_QUICK_MAX_PICTURES)
      else if (message.type === "blind") views = []
      else if (message.type === "interrupt") {
        send({ type: "clear" })
        post({ type: "session.instructions.append", delegation_id: null, content: "The caller asked you to stop talking. Stop now and listen." })
      } else if (message.type === "say") {
        add("user", message.text)
        send({ type: "asked", text: message.text })
        post({ type: "session.instructions.append", delegation_id: null, content: `The caller typed this instead of saying it. Answer it, or delegate it: ${message.text.slice(0, MAX_APPEND)}` })
      }
    },
    close() {
      stop.abort()
      post({ type: "session.close" })
      closing = true
      socket.close(1000)
    },
  }
}
