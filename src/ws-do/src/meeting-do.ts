import { DurableObject } from "cloudflare:workers"
import { createLogger, MachineTunnelResFrameSchema } from "@alook/shared"
import { meetingRuntime, type MeetingBotState } from "@alook/shared/community-meeting"
import { MEETING_SOUND_BYTES_PER_MS, MEETING_SOUND_KEPT_MS, MeetingClientMessageSchema, MeetingPreparationSchema, type MeetingPreparation, type MeetingServerMessage } from "@alook/shared/community-meeting-live"
import { createDb, queries } from "@alook/shared/db"
import { SteadyTranscriber, type SteadyPosition } from "./meetings/steady-transcriber"
import type { TranscriberConfig } from "./meetings/transcriber"
import { readTranscribers } from "./meetings/transcribers"
import { relayTunnelToMachine } from "./ws-durable/machine-control"

const log = createLogger({ service: "meeting-do" })

const PREPARED = "prepared"
const POSITION = "position"
const ENDED = "ended"
const KEY = "key:"
const KEY_LIVES_MS = 12 * 60 * 60_000
const MAX_SOUND_FRAME = 65_536
const LONGEST_MEETING_MS = 6 * 60 * 60_000
const LONGEST_QUIET_MS = 30 * 60_000
/** A phone that comes back within this time goes on as if nothing had happened. */
const WAIT_FOR_RECORDER_MS = 30_000
const TICK_MS = 5_000
const WAKE_EVERY_MS = 10_000
const LONGEST_WAKE_WAIT_MS = 5 * 60_000
const GIVE_UP_AFTER_MS = 24 * 60 * 60_000
const HELPER_AWAY_MS = 3 * 60_000
const HELPER_LIMIT_MS = 15 * 60_000

type Line = Parameters<typeof queries.communityMeeting.addLine>[2]
type Waiting = NonNullable<Awaited<ReturnType<typeof queries.communityMeeting.waitingBots>>>

/** One meeting: it hears, saves what was said, and makes sure that the bot in charge notices. */
export class MeetingDurableObject extends DurableObject<Env> {
  private readonly sockets = new Set<WebSocket>()
  private recorder: WebSocket | null = null
  private transcriber: SteadyTranscriber | null = null
  private starting: Promise<SteadyTranscriber | null> | null = null
  private resting: Promise<void> = Promise.resolve()
  private unsaved: Line[] = []
  private saving: Promise<void> | null = null
  private heardAt = 0
  private tick: ReturnType<typeof setInterval> | undefined
  private absence: ReturnType<typeof setTimeout> | undefined
  private botState: MeetingBotState | null = null
  private wokenAt = 0
  private misses = 0

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (request.method === "POST") {
      if (url.pathname === "/prepare") return this.prepare(await request.json().catch(() => null))
      if (url.pathname === "/changed") {
        this.tell({ type: "changed" })
        await this.wakeSoon(true)
        return Response.json({ ok: true })
      }
      if (url.pathname === "/ended") {
        await this.end()
        return Response.json({ ok: true })
      }
      if (url.pathname === "/removed") {
        await this.ctx.storage.deleteAll()
        await this.ctx.storage.deleteAlarm()
        this.transcriber?.close()
        this.leave("ended")
        return Response.json({ ok: true })
      }
      return new Response("Not found", { status: 404 })
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected WebSocket", { status: 426 })
    const key = `${KEY}${url.searchParams.get("key") ?? ""}`
    const expiresAt = await this.ctx.storage.get<number>(key)
    if (!expiresAt || expiresAt < Date.now()) {
      if (expiresAt) await this.ctx.storage.delete(key)
      return new Response("Meeting not found", { status: 404 })
    }
    const { 0: client, 1: server } = new WebSocketPair()
    server.binaryType = "arraybuffer"
    server.accept()
    this.hold(server)
    return new Response(null, { status: 101, webSocket: client })
  }

  async alarm(): Promise<void> {
    await this.wakeBots()
  }

  private config(id: string): TranscriberConfig | undefined {
    return readTranscribers(this.env as unknown as Record<string, unknown>).find((config) => config.id === id && config.key)
  }

  private async prepare(input: unknown): Promise<Response> {
    const parsed = MeetingPreparationSchema.safeParse(input)
    if (!parsed.success) return Response.json({ error: "invalid meeting" }, { status: 400 })
    if (!this.config(parsed.data.transcriberId)) return Response.json({ error: "this transcription service is not set up" }, { status: 501 })
    const key = crypto.randomUUID()
    const old = [...await this.ctx.storage.list<number>({ prefix: KEY })].filter(([, expiresAt]) => expiresAt < Date.now()).map(([name]) => name)
    await Promise.all([this.ctx.storage.put({ [PREPARED]: parsed.data, [`${KEY}${key}`]: Date.now() + KEY_LIVES_MS }), old.length > 0 ? this.ctx.storage.delete(old.slice(0, 128)) : undefined])
    return Response.json({ key })
  }

  private hold(socket: WebSocket) {
    const openedAt = Date.now()
    let soundBytes = 0
    const leave = () => {
      this.sockets.delete(socket)
      if (this.recorder === socket) {
        this.recorder = null
        this.absence = setTimeout(() => { void this.pause() }, WAIT_FOR_RECORDER_MS)
      }
    }
    this.sockets.add(socket)
    if (this.botState) this.send(socket, { type: "bot", state: this.botState })
    socket.addEventListener("close", leave)
    socket.addEventListener("error", leave)
    socket.addEventListener("message", ({ data }) => {
      if (typeof data !== "string") {
        if (this.recorder !== socket) return
        const sound = new Uint8Array(data as ArrayBuffer)
        soundBytes += sound.byteLength
        const most = (Date.now() - openedAt + MEETING_SOUND_KEPT_MS + 60_000) * MEETING_SOUND_BYTES_PER_MS
        if (sound.byteLength > MAX_SOUND_FRAME || sound.byteLength % 2 !== 0 || soundBytes > most) socket.close(1008)
        else this.transcriber?.hear(sound)
        return
      }
      const message = parseMessage(data)
      if (message?.type === "record") void this.record(socket)
      else if (this.recorder !== socket) return
      else if (message?.type === "skip") this.transcriber?.skip(message.ms)
      else if (message?.type === "stop") {
        this.recorder = null
        void this.pause()
      }
    })
  }

  private async record(socket: WebSocket) {
    if (this.recorder && this.recorder !== socket) {
      this.send(this.recorder, { type: "over", reason: "replaced" })
      this.recorder.close(1000)
    }
    clearTimeout(this.absence)
    this.recorder = socket
    this.starting ??= this.listen().finally(() => { this.starting = null })
    const transcriber = await this.starting
    if (this.recorder !== socket) return
    if (!transcriber) {
      this.recorder = null
      this.send(socket, { type: "over", reason: "ended" })
      return
    }
    this.send(socket, { type: "ready", ms: transcriber.position.clockMs })
    void this.mark("recording")
    // Shows at once whether the bot can take part, before anybody has spoken.
    void this.greet()
  }

  private async listen(): Promise<SteadyTranscriber | null> {
    await this.resting
    if (this.transcriber) return this.transcriber
    const stored = await this.ctx.storage.get<unknown>([PREPARED, POSITION, ENDED])
    const prepared = stored.get(PREPARED) as MeetingPreparation | undefined
    const config = prepared && this.config(prepared.transcriberId)
    if (!config || stored.get(ENDED)) return null
    const run = Date.now().toString(36)
    this.heardAt = Date.now()
    const transcriber = new SteadyTranscriber(config, { language: prepared.language, terms: prepared.terms }, {
      words: (words) => {
        this.heardAt = Date.now()
        if (!words.text.trim()) return
        if (!words.final) this.tell({ type: "words", speaker: words.speaker, text: words.text })
        else this.save({ kind: "speech", sourceId: `${run}:${words.id}`, speaker: words.speaker, startMs: words.startMs, endMs: words.endMs, text: words.text.trim().slice(0, 4_000) })
      },
      gap: (startMs, endMs) => {
        if (endMs - startMs >= 1_000) this.save({ kind: "gap", sourceId: `gap:${run}:${Math.round(startMs)}`, startMs, endMs, text: "" })
      },
      state: (state, reason) => {
        this.tell({ type: "service", state })
        if (state !== "listening") log.warn("meeting_transcriber", { state, reason, transcriber: config.id })
      },
    })
    transcriber.start(stored.get(POSITION) as SteadyPosition | undefined)
    this.transcriber = transcriber
    this.tick = setInterval(() => { void this.check() }, TICK_MS)
    return transcriber
  }

  /** Saves in order and does not give up while the meeting goes on. */
  private save(line: Line) {
    this.unsaved.push(line)
    this.saving ??= this.saveAll().finally(() => { this.saving = null })
  }

  private async saveAll(): Promise<void> {
    const prepared = await this.ctx.storage.get<MeetingPreparation>(PREPARED)
    if (!prepared) { this.unsaved = []; return }
    for (let tries = 0; this.unsaved.length > 0;) {
      try {
        await queries.communityMeeting.addLine(createDb(this.env.DB), prepared.meetingId, this.unsaved[0]!)
        this.unsaved.shift()
        tries = 0
      } catch (error) {
        log.warn("meeting_line_not_saved", { error: String(error), waiting: this.unsaved.length })
        await new Promise((resolve) => { setTimeout(resolve, Math.min(500 * 2 ** tries, 15_000)) })
        tries += 1
        continue
      }
      this.tell({ type: "changed" })
      await this.wakeSoon(false)
    }
  }

  private async check() {
    const transcriber = this.transcriber
    if (!transcriber) return
    if (this.unsaved.length === 0) {
      const position = transcriber.settled
      await this.ctx.storage.put<SteadyPosition>(POSITION, position)
      if (this.recorder) this.send(this.recorder, { type: "heard", ms: position.clockMs })
    }
    const reason = transcriber.position.clockMs > LONGEST_MEETING_MS ? "long" : Date.now() - this.heardAt > LONGEST_QUIET_MS ? "quiet" : null
    if (!reason || !this.recorder) return
    const recorder = this.recorder
    this.recorder = null
    this.send(recorder, { type: "over", reason })
    recorder.close(1000)
    await this.pause()
  }

  private async pause(): Promise<void> {
    await this.rest()
    // Somebody may have started again while the last words came in.
    if (!this.recorder) await this.mark("paused")
  }

  /** What the owner sees from anywhere. */
  private async mark(state: "recording" | "paused"): Promise<void> {
    const prepared = await this.ctx.storage.get<MeetingPreparation>(PREPARED)
    if (!prepared) return
    try {
      await queries.communityMeeting.update(createDb(this.env.DB), prepared.ownerUserId, prepared.meetingId, { state })
    } catch (error) {
      log.warn("meeting_state_not_saved", { error: String(error) })
    }
    this.tell({ type: "changed" })
  }

  /** Stops hearing, keeps all that was said, and remembers where to go on. */
  private rest(): Promise<void> {
    clearTimeout(this.absence)
    clearInterval(this.tick)
    const transcriber = this.transcriber
    this.transcriber = null
    if (transcriber) this.resting = transcriber.finish().then(async () => {
      await this.ctx.storage.put<SteadyPosition>(POSITION, transcriber.position)
      while (this.saving) await this.saving
    })
    return this.resting
  }

  private async end(): Promise<void> {
    const prepared = await this.ctx.storage.get<MeetingPreparation>(PREPARED)
    await this.ctx.storage.put(ENDED, true)
    await this.rest()
    if (this.recorder) this.send(this.recorder, { type: "over", reason: "ended" })
    this.recorder = null
    // Comes after the last words, so the bot has read them all when it closes its notes.
    if (prepared) await queries.communityMeeting.addLine(createDb(this.env.DB), prepared.meetingId, { kind: "ended", sourceId: "ended", text: "" })
    this.tell({ type: "changed" })
    await this.wakeSoon(true)
  }

  private leave(reason: "ended") {
    this.tell({ type: "over", reason })
    for (const socket of this.sockets) socket.close(1000)
    this.sockets.clear()
    this.recorder = null
  }

  private async wakeSoon(now: boolean): Promise<void> {
    const at = now ? Date.now() : Math.max(Date.now(), this.wokenAt + WAKE_EVERY_MS)
    const planned = await this.ctx.storage.getAlarm()
    if (planned === null || planned > at) await this.ctx.storage.setAlarm(at)
  }

  private async greet() {
    const prepared = await this.ctx.storage.get<MeetingPreparation>(PREPARED)
    const row = prepared && await queries.communityMeeting.get(createDb(this.env.DB), prepared.ownerUserId, prepared.meetingId)
    if (row?.botUserId) this.show(await this.wake(row, row.botUserId))
  }

  private async wakeBots(): Promise<void> {
    const prepared = await this.ctx.storage.get<MeetingPreparation>(PREPARED)
    if (!prepared) return
    this.wokenAt = Date.now()
    const db = createDb(this.env.DB)
    const waiting = await queries.communityMeeting.waitingBots(db, prepared.meetingId)
    if (!waiting || waiting.bots.length === 0) { this.misses = 0; return }
    const { meeting, bots } = waiting
    const states = new Map(await Promise.all(bots.map(async (bot) => [bot, await this.wake(meeting, bot)] as const)))
    const lead = meeting.botUserId ? states.get(meeting.botUserId) : undefined
    if (lead) this.show(lead)
    if (await this.answerForMissing(waiting, states)) { await this.wakeSoon(true); return }
    this.misses = [...states.values()].includes("listening") ? 0 : this.misses + 1
    if (meeting.endedAtMs && Date.now() - meeting.endedAtMs > GIVE_UP_AFTER_MS) return
    const wait = Math.min(WAKE_EVERY_MS * 2 * 2 ** this.misses, LONGEST_WAKE_WAIT_MS)
    const planned = await this.ctx.storage.getAlarm()
    if (planned === null) await this.ctx.storage.setAlarm(Date.now() + wait)
  }

  /** The bot in charge must not wait for one that cannot answer. */
  private async answerForMissing({ meeting }: Waiting, states: ReadonlyMap<string, MeetingBotState>): Promise<boolean> {
    const db = createDb(this.env.DB)
    let answered = false
    for (const { seq, botUserId, createdAtMs } of await queries.communityMeeting.openHelp(db, meeting.id)) {
      const age = Date.now() - createdAtMs
      const state = states.get(botUserId)
      const text = state === "unsupported" || state === "outdated" || state === "failed" ? "（这个 Bot 现在不能参加会议。）"
        : state !== "listening" && age > HELPER_AWAY_MS ? "（没联系上这个 Bot。）"
        : age > HELPER_LIMIT_MS ? "（这个 Bot 没有在限定时间内答复。）" : null
      if (!text) continue
      await queries.communityMeeting.addLine(db, meeting.id, { kind: "helped", sourceId: `helped:${seq}`, toSeq: seq, botUserId, text })
      answered = true
    }
    if (answered) this.tell({ type: "changed" })
    return answered
  }

  private async wake(meeting: Waiting["meeting"], botUserId: string): Promise<MeetingBotState> {
    const bot = await queries.communityBot.getBotOwnedBy(createDb(this.env.DB), botUserId, meeting.ownerUserId)
    if (!bot?.machineId) return "away"
    if (!meetingRuntime(bot.runtime)) return "unsupported"
    const requestId = crypto.randomUUID()
    const { status, parsed } = await relayTunnelToMachine(this.env, bot.machineId, JSON.stringify({
      type: "machine:meeting", requestId, machineId: bot.machineId, ownerUserId: meeting.ownerUserId, botUserId, meetingId: meeting.id, projectPath: meeting.projectPath,
    }))
    if (status === 409) return "outdated"
    const reply = MachineTunnelResFrameSchema.safeParse(parsed)
    return reply.success && reply.data.requestId === requestId && reply.data.meeting ? reply.data.meeting.state : "away"
  }

  private show(state: MeetingBotState) {
    this.botState = state
    this.tell({ type: "bot", state })
  }

  private tell(message: MeetingServerMessage) {
    for (const socket of this.sockets) this.send(socket, message)
  }

  private send(socket: WebSocket, message: MeetingServerMessage) {
    try { socket.send(JSON.stringify(message)) } catch { this.sockets.delete(socket) }
  }
}

function parseMessage(data: string) {
  try {
    return MeetingClientMessageSchema.parse(JSON.parse(data))
  } catch {
    return null
  }
}
