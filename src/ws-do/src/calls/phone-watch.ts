import { createLogger } from "@alook/shared"
import type { CallServerMessage } from "@alook/shared/call-live"
import { reportPhoneCall, watchPhoneCall, type QuickModel } from "@alook/shared/call-model"
import type { PhoneCallTask, PhoneWords } from "@alook/shared/call-phone"
import type { CallLanguage } from "@alook/shared/call-text"
import type { ModelBest } from "./minicpm-talk"
import type { PhoneTalk } from "./phone-talk"
import { bothSides, createSideEars, isEcho, letters } from "./side-ears"

const log = createLogger({ service: "phone-watch" })
const TICK_MS = 500
/** One sentence may arrive in parts. It is thought about when nothing has followed for this long. */
const SETTLE_MS = 1_200
/** When they talk without a pause. */
const LONGEST_MS = 8_000
/** A view that changed while nobody says anything new is looked at this often at most. */
const LOOK_MS = 15_000
/** The speech model passes words on a little later than they are said. It also reports words in silence. */
const LATE_WORDS_MS = 10_000
/** About half a minute of views, to find the one that somebody talked about. */
const KEPT_VIEWS = 10
const MAX_HISTORY = 120
const KEPT_NOTES = 20
const RETRY_MS = 5_000
/** One slow answer does not mean that the model takes no pictures. */
const MAX_BLIND = 2
/** Without the other person's words there is nothing to listen to. */
const MAX_BREAKS = 3

type WatchOptions = {
  language: CallLanguage
  /** The phone can give the owner's bot something to look up or to do. */
  tasks?: boolean
  send: (message: CallServerMessage) => void
  onLost: () => void
  mayAsk: () => boolean
}
type View = { at: number; picture: string }

/** Listens in on a phone call for the owner and looks at its window. It is never heard, and only the owner reads what it writes. */
export async function openPhoneWatch(service: ModelBest, model: QuickModel, task: PhoneCallTask, call: WatchOptions, signal?: AbortSignal): Promise<PhoneTalk> {
  const { language } = call
  const stop = new AbortController()
  const turns: PhoneWords[] = []
  const notes: string[] = []
  const orders: string[] = []
  /** When somebody on each side may last have spoken. */
  const voiceAt = { user: Number.NEGATIVE_INFINITY, owner: Number.NEGATIVE_INFINITY }
  let views: View[] = []
  /** Words that were not thought about yet. `spokenAt` is when they were said. */
  let news: { since: number; at: number; spokenAt: number; owner: boolean } | null = null
  let thinking = false
  let thoughtAt = Date.now()
  let lookedAt = 0
  let blind = false
  let blindAnswers = 0
  let paused = false
  let over = false
  let breaks = 0

  function finish() {
    over = true
    clearInterval(watch)
    stop.abort()
    for (const side of Object.values(sides)) side.close()
  }

  function heard(role: "user" | "owner", words: string) {
    if (over || paused) return true
    const now = Date.now()
    const spokenAt = voiceAt[role]
    if (now - spokenAt > LATE_WORDS_MS) {
      log.info("watch_words_not_real", { by: role, letters: letters(words).length })
      return false
    }
    if (role === "user") breaks = 0
    // From the loudspeaker the microphone catches the other person as well.
    const again = turns.slice(-3).find((turn) => turn.role !== role && (role === "owner" ? isEcho(words, turn.text) : isEcho(turn.text, words)))
    if (again) {
      if (role === "owner") return true
      turns.splice(turns.indexOf(again), 1)
    }
    turns.push({ role, text: words })
    call.send({ type: "asked", text: words, ...(role === "owner" && { owner: true as const }) })
    news = { since: news?.since ?? now, at: now, spokenAt, owner: role === "owner" || Boolean(news?.owner) }
    return true
  }

  /** The view when the words were said, and the newest one. */
  function look(spokenAt?: number) {
    if (blind) return []
    const newest = views.at(-1)
    const then = spokenAt === undefined ? undefined : [...views].reverse().find(({ at }) => at <= spokenAt) ?? views[0]
    return [...new Set([then, newest])].filter((view) => view !== undefined)
  }

  async function think(question?: string) {
    const about = news
    const seen = look(about?.spokenAt)
    if (question === undefined) {
      news = null
      thinking = true
      thoughtAt = Date.now()
      lookedAt = views.at(-1)?.at ?? 0
    }
    const begun = Date.now()
    const result = call.mayAsk() ? await watchPhoneCall(model, task, {
      language, history: turns.slice(-MAX_HISTORY), question, pictures: seen.map(({ picture }) => picture),
      notes, orders: call.tasks ? orders : null, ownerSpoke: about?.owner === true,
    }, stop.signal) : { note: null, blind: false }
    if (question === undefined) thinking = false
    if (over) return
    const { note } = result
    log.info("watch_thought", { asked: question !== undefined, pictures: seen.length, blind: result.blind, wrote: note?.state ?? "nothing", ms: Date.now() - begun })
    if (seen.length > 0) blindAnswers = result.blind ? blindAnswers + 1 : 0
    if (blindAnswers >= MAX_BLIND && !blind) {
      blind = true
      views = []
      call.send({ type: "unseen" })
    }
    if (paused) return
    if (note?.state === "lookup" || note?.state === "task") {
      orders.push(note.say)
      call.send(note.state === "task" ? { type: "task", text: note.say } : { type: "lookup", text: note.say, ...(question === undefined && !about?.owner && { other: true as const }) })
    } else if (note && (question !== undefined || !notes.some((before) => letters(before) === letters(note.say)))) {
      notes.push(note.say)
      if (notes.length > KEPT_NOTES) notes.shift()
      call.send({ type: "note", text: note.say, ...(question !== undefined && { answer: true as const }) })
    } else if (question !== undefined) call.send({ type: "note", text: language === "zh-CN" ? "没有想出来，请再问一次。" : "No answer this time. Please ask again.", answer: true })
  }

  const side = (role: "user" | "owner", who: string, onAway?: () => void) => createSideEars(service, { language, who, onHeard: (words) => heard(role, words), onAway, retryMs: RETRY_MS }, stop.signal)
  const sides = {
    user: side("user", "the other person on the line", () => {
      if (over || ++breaks < MAX_BREAKS) return
      finish()
      call.onLost()
    }),
    owner: side("owner", "the owner of the phone"),
  }
  const watch = setInterval(() => {
    const now = Date.now()
    const quiet = now - Math.max(sides.user.spokeAt(), sides.owner.spokeAt()) > 1_000
    sides.user.keepFresh(quiet)
    sides.owner.keepFresh(quiet)
    if (paused || thinking) return
    if (news ? now - news.at >= SETTLE_MS || now - news.since >= LONGEST_MS : (views.at(-1)?.at ?? 0) > lookedAt && now - thoughtAt >= LOOK_MS) void think()
  }, TICK_MS)
  signal?.addEventListener("abort", finish, { once: true })
  try {
    // The owner should not believe that somebody listens when nobody does.
    await sides.user.open()
  } catch (error) {
    finish()
    throw error
  }
  return {
    hear: (sound) => {
      if (over || paused) return
      const { other, owner } = bothSides(sound)
      sides.user.hear(other)
      sides.owner.hear(owner)
    },
    pause: (on) => {
      paused = on
      if (!on) return
      news = null
      views = []
    },
    voice: (by) => { voiceAt[by === "owner" ? "owner" : "user"] = Date.now() },
    found: (text) => { if (text) notes.push(text.slice(0, 500)) },
    receive: (message) => {
      if (over) return
      if (message.type === "frame") {
        if (!blind && !paused) views = [...views, { at: Date.now(), picture: message.picture }].slice(-KEPT_VIEWS)
      } else if (message.type === "blind") views = []
      else if (message.type === "say") void think(message.text)
    },
    close: finish,
    report: () => reportPhoneCall(model, task, { language, turns }),
  }
}
