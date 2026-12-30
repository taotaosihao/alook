import {
  MAX_MEETING_PICTURE_BYTES,
  MeetingConfirmRequestSchema,
  MeetingCreateRequestSchema,
  MeetingHandOffRequestSchema,
  MeetingLineUpdateRequestSchema,
  MeetingQuestionRequestSchema,
  MeetingReportRequestSchema,
  MeetingUpdateRequestSchema,
  MeetingWorkRequestSchema,
  createLogger,
  formatHandle,
  meetingHandOffMessage,
  meetingRuntime,
  type MeetingDetail,
  type MeetingReportRequest,
  type MeetingSetup,
  type MeetingWork,
} from "@alook/shared"
import type { MeetingPreparation } from "@alook/shared/community-meeting-live"
import { readPageCoverBody } from "@alook/shared/page-cover"
import { queries, type Database } from "@alook/shared/db"
import { Hono, type Context } from "hono"
import { requireCommunityActor, requireHumanAuth } from "../middleware/auth"
import { openBotChat, sendToBot } from "./bot-chat"
import { getDb, getPrimaryDb } from "../services/db"
import { withIdempotency } from "../services/idempotency"
import { recentOwnerChat } from "../services/owner-chat"
import { getConditionalMediaResponse } from "../services/r2-conditional-media"
import { checkRateLimit } from "../services/rate-limit"
import { wsDoFetch } from "../services/ws-do-client"
import type { AppEnv } from "../types"
import { parseValidatedJsonBody, requireBotActor } from "./route-helpers"

const log = createLogger({ service: "api-meetings" })
const meetings = queries.communityMeeting
type Stored = NonNullable<Awaited<ReturnType<typeof meetings.get>>>

const CONTEXT_LINES = 1_000
const RETELL_KINDS: readonly string[] = ["answer", "help"]
/** Alone they give the bot no reason to do something. */
const QUIET_KINDS: readonly string[] = [...RETELL_KINDS, "picture"]

const parse = <T>(c: Context<AppEnv>, schema: Parameters<typeof parseValidatedJsonBody<T>>[1]) => parseValidatedJsonBody<T>(c.req.raw, schema, "invalid meeting request", "invalid JSON")
const notFound = (c: Context<AppEnv>) => c.json({ error: "meeting not found" }, 404)
const owned = (c: Context<AppEnv>, db: Database) => meetings.get(db, c.get("humanAuth")!.userId, c.req.param("id")!)

async function live(c: Context<AppEnv>, path: string, body?: unknown): Promise<Response | null> {
  try {
    return await wsDoFetch(c.env, `/meetings/${path}`, body === undefined ? { signal: AbortSignal.timeout(10_000) } : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000),
    }, { label: "meeting", type: path.split("/").at(-1)! })
  } catch (err) {
    log.warn("meeting_service_unreachable", { err })
    return null
  }
}
/** Tells whoever watches, and the bots that have something to do. What was saved stays saved if this fails. */
async function changed(c: Context<AppEnv>, id: string): Promise<void> {
  await (await live(c, `${id}/changed`, {}))?.body?.cancel()
}
async function setupOf(c: Context<AppEnv>): Promise<MeetingSetup | null> {
  const response = await live(c, "setup")
  if (response?.ok) return response.json<MeetingSetup>()
  await response?.body?.cancel()
  return null
}
async function detail(db: Database, row: Stored): Promise<MeetingDetail> {
  return meetings.presentMeetingDetail(row, await meetings.notes(db, row.id))
}
/** The owner's bots that can take part in meetings. */
async function meetingBots(db: Database, ownerUserId: string) {
  return (await queries.communityBot.listBotsForOwner(db, ownerUserId))
    .filter((bot) => bot.isActive && bot.machineId && meetingRuntime(bot.runtime))
    .map((bot) => ({ id: bot.id, name: bot.name, handle: `@${formatHandle(bot.name, bot.discriminator)}`, about: bot.description.slice(0, 200) }))
}

async function leadWork(db: Database, row: Stored, botUserId: string, fresh: boolean): Promise<MeetingWork> {
  const none: MeetingWork = { role: "none", over: row.state === "ended" }
  const newest = await meetings.newestRev(db, row.id)
  if (newest <= row.readRev) return none
  // A new session also gets what an earlier one has read, as far as it is useful.
  const after = fresh ? Math.max(0, Math.min(row.readRev, newest - CONTEXT_LINES)) : row.readRev
  const { lines } = await meetings.lines(db, row.id, after, CONTEXT_LINES)
  if (!lines.some(({ rev, kind }) => rev > row.readRev && !QUIET_KINDS.includes(kind))) return none
  const work: Extract<MeetingWork, { role: "lead" }> = { role: "lead", meeting: about(row), upTo: lines.at(-1)!.rev, lines: fresh ? lines : lines.filter(({ kind }) => !RETELL_KINDS.includes(kind)) }
  if (!fresh) return work
  const [notes, bots, chat] = await Promise.all([meetings.notes(db, row.id), meetingBots(db, row.ownerUserId), recentOwnerChat(db, row.ownerUserId, botUserId)])
  return {
    ...work,
    start: {
      notes,
      bots: bots.filter(({ id }) => id !== botUserId).map(({ handle, about }) => ({ handle, about })),
      chat: chat.lines,
    },
  }
}
/** Account deletion removes everything under the owner. */
const picturesOf = (row: Stored) => `meetings/${row.ownerUserId}/${row.id}/`
async function removePictures(bucket: AppEnv["Bindings"]["COMMUNITY_MEDIA"], row: Stored): Promise<void> {
  for (let more = true; more;) {
    const page = await bucket.list({ prefix: picturesOf(row) })
    if (page.objects.length > 0) await bucket.delete(page.objects.map(({ key }) => key))
    more = page.truncated
  }
}
async function nameOf(text: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).slice(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("")
}
const about = (row: Stored) => ({ id: row.id, title: row.title, projectPath: row.projectPath, language: row.language, ended: row.state === "ended", startedAt: new Date(row.createdAtMs).toISOString(), speakers: row.speakers })

async function saveLeadReply(db: Database, row: Stored, botUserId: string, { upTo, reply }: Extract<MeetingReportRequest, { role: "lead" }>): Promise<boolean> {
  const bots = reply.help.length > 0 ? (await meetingBots(db, row.ownerUserId)).filter(({ id }) => id !== botUserId) : []
  // The bot may report twice about the same lines. The same question stays one, another question is another one.
  const names = await Promise.all(reply.help.map(({ bot, question }) => nameOf(`${bot}\n${question}`)))
  return meetings.saveReply(db, row, {
    botUserId, upTo, notes: reply.notes === "无" ? [] : reply.notes,
    lines: [
      ...reply.answers.map(({ to, text }) => ({ kind: "answer" as const, sourceId: `answer:${to}:${upTo}`, toSeq: to, text })),
      ...reply.help.map(({ bot, question }, index) => {
        const wanted = bot.replace(/^@/, "").toLowerCase()
        const found = bots.filter(({ name, handle }) => handle.slice(1).toLowerCase() === wanted || name.toLowerCase() === wanted)
        return found.length === 1
          ? { kind: "help" as const, sourceId: `help:${upTo}:${names[index]}`, botUserId: found[0]!.id, text: question }
          : { kind: "helped" as const, sourceId: `help:${upTo}:${names[index]}`, text: `（没找到能参加会议的 Bot「${bot}」。${bots.length > 0 ? `可以找：${bots.map(({ handle }) => handle).join("、")}` : "没有其他 Bot 可以找"}。）` }
      }),
    ],
  })
}

export const meetingsRoutes = new Hono<AppEnv>()
  .get("/setup", requireHumanAuth(), async (c) => {
    const setup = await setupOf(c)
    return setup ? c.json(setup, 200, { "Cache-Control": "private, max-age=60" }) : c.json({ error: "meetings are unavailable" }, 503)
  })
  .get("/", requireHumanAuth(), async (c) => {
    const cursor = c.req.query("cursor")
    const [at, id, ...rest] = cursor?.split("|") ?? []
    if (cursor && (!/^\d{1,15}$/.test(at ?? "") || !id || id.length > 100 || rest.length > 0)) return c.json({ error: "invalid cursor" }, 400)
    return c.json(await meetings.list(getDb(c.env.DB), c.get("humanAuth")!.userId, cursor ? { at: Number(at), id: id! } : undefined))
  })
  .post("/", requireHumanAuth(), async (c) => {
    const ownerUserId = c.get("humanAuth")!.userId
    return withIdempotency(c.req.raw, { resolveDb: () => getPrimaryDb(c.env.DB), userId: ownerUserId, routeScope: "/api/community/meetings" }, async () => {
      const [body, error] = await parse(c, MeetingCreateRequestSchema)
      if (error) return error
      const db = getPrimaryDb(c.env.DB)
      const [bot, setup] = await Promise.all([queries.communityBot.getBotOwnedBy(db, body.botId, ownerUserId), setupOf(c)])
      if (!bot?.machineId) return c.json({ error: "bot not found" }, 404)
      if (!meetingRuntime(bot.runtime)) return c.json({ error: "this bot cannot take part in meetings" }, 409)
      if (!setup) return c.json({ error: "meetings are unavailable" }, 503)
      const transcriber = body.transcriberId ? setup.transcribers.find(({ id }) => id === body.transcriberId) : setup.transcribers[0]
      if (!transcriber) return c.json({ error: "transcription is not set up" }, 501)
      const row = await meetings.create(db, { ownerUserId, botUserId: bot.id, title: body.title, projectPath: body.projectPath, language: body.language, transcriberId: transcriber.id })
      return c.json({ meeting: meetings.presentMeetingDetail(row, []) }, 201)
    })
  })
  .get("/:id", requireHumanAuth(), async (c) => {
    const db = getDb(c.env.DB)
    const row = await owned(c, db)
    return row ? c.json({ meeting: await detail(db, row) }) : notFound(c)
  })
  .get("/:id/lines", requireHumanAuth(), async (c) => {
    const after = c.req.query("after") ?? "0"
    if (!/^\d{1,12}$/.test(after)) return c.json({ error: "invalid position" }, 400)
    const db = getDb(c.env.DB)
    const row = await owned(c, db)
    return row ? c.json(await meetings.lines(db, row.id, Number(after))) : notFound(c)
  })
  /** Opens the live connection of this meeting, for recording or for watching. */
  .post("/:id/connect", requireHumanAuth(), async (c) => {
    const db = getPrimaryDb(c.env.DB)
    const [row, rate] = await Promise.all([owned(c, db), checkRateLimit(c.env, "community:meetingSession", c.get("humanAuth")!.userId)])
    if (!row) return notFound(c)
    if (!rate.allowed) return c.json({ error: "too many requests" }, 429)
    const bot = row.botUserId ? await queries.communityBot.getBotOwnedBy(db, row.botUserId, row.ownerUserId) : null
    const response = await live(c, `${row.id}/prepare`, {
      meetingId: row.id, ownerUserId: row.ownerUserId, transcriberId: row.transcriberId, language: row.language,
      terms: [bot?.name, row.title, ...Object.values(row.speakers)].filter((term) => term !== undefined && term !== "").map((term) => term!.slice(0, 40)).slice(0, 50),
    } satisfies MeetingPreparation)
    if (!response?.ok) {
      await response?.body?.cancel()
      return response?.status === 501 ? c.json({ error: "transcription is not set up" }, 501) : c.json({ error: "meetings are unavailable" }, 503)
    }
    const { key } = await response.json<{ key: string }>()
    return c.json({ key }, 200, { "Cache-Control": "no-store" })
  })
  .patch("/:id", requireHumanAuth(), async (c) => {
    const [body, error] = await parse(c, MeetingUpdateRequestSchema)
    if (error) return error
    const db = getPrimaryDb(c.env.DB)
    const ownerUserId = c.get("humanAuth")!.userId
    const { botId, ended, speakers } = body
    if (botId) {
      const bot = await queries.communityBot.getBotOwnedBy(db, botId, ownerUserId)
      if (!bot?.machineId) return c.json({ error: "bot not found" }, 404)
      if (!meetingRuntime(bot.runtime)) return c.json({ error: "this bot cannot take part in meetings" }, 409)
    }
    const row = await meetings.update(db, ownerUserId, c.req.param("id"), { ...(speakers ? { speakers } : {}), ...(botId ? { botUserId: botId } : {}), ...(ended ? { state: "ended" } : {}) })
    if (!row) return await owned(c, db) ? c.json({ error: "this meeting has ended" }, 409) : notFound(c)
    if (ended) {
      const response = await live(c, `${row.id}/ended`, {})
      await response?.body?.cancel()
      // Without this line the bot would never close its notes.
      if (!response?.ok) await meetings.addLine(db, row.id, { kind: "ended", sourceId: "ended", text: "" })
    } else await changed(c, row.id)
    return c.json({ meeting: await detail(db, row) })
  })
  .post("/:id/questions", requireHumanAuth(), async (c) => {
    const [body, error] = await parse(c, MeetingQuestionRequestSchema)
    if (error) return error
    const db = getPrimaryDb(c.env.DB)
    const row = await owned(c, db)
    if (!row) return notFound(c)
    const line = await meetings.addLine(db, row.id, { kind: "question", sourceId: `question:${c.req.header("Idempotency-Key")?.slice(0, 100) ?? crypto.randomUUID()}`, text: body.text })
    if (line) await changed(c, row.id)
    return c.json({ ok: true }, 201)
  })
  /** What the meeting shows now. The page sends it each time the view changes. */
  .post("/:id/pictures", requireHumanAuth(), async (c) => {
    const db = getPrimaryDb(c.env.DB)
    const [row, rate, body] = await Promise.all([owned(c, db), checkRateLimit(c.env, "community:upload", c.get("humanAuth")!.userId), readPageCoverBody(c.req.raw, MAX_MEETING_PICTURE_BYTES)])
    if (!row) return notFound(c)
    if (row.state === "ended") return c.json({ error: "this meeting has ended" }, 409)
    if (!rate.allowed) return c.json({ error: "too many requests" }, 429)
    const at = c.req.query("at") ?? ""
    if (!/^\d{1,9}$/.test(at) || !body.ok || body.bytes[0] !== 0xff || body.bytes[1] !== 0xd8 || body.bytes[2] !== 0xff) return c.json({ error: "invalid picture" }, 400)
    const name = `${crypto.randomUUID()}.jpg`
    await c.env.COMMUNITY_MEDIA.put(`${picturesOf(row)}${name}`, body.bytes, { httpMetadata: { contentType: "image/jpeg" } })
    await meetings.addLine(db, row.id, { kind: "picture", sourceId: `picture:${name}`, text: name, startMs: Number(at) })
    await changed(c, row.id)
    return c.json({ ok: true }, 201)
  })
  .get("/:id/pictures/:seq", requireCommunityActor(), async (c) => {
    const actor = c.get("actor")!
    const db = getDb(c.env.DB)
    const row = actor.kind === "human" || actor.kind === "bot" ? await meetings.get(db, actor.kind === "bot" ? actor.ownerUserId : actor.userId, c.req.param("id")) : null
    const allowed = row && /^\d{1,9}$/.test(c.req.param("seq")) && (actor.kind === "human" || row.botUserId === actor.userId)
    const name = allowed ? await meetings.picture(db, row.id, Number(c.req.param("seq"))) : null
    // Asked again each time, because the meeting may have been deleted or another account signed in.
    const file = name ? await getConditionalMediaResponse(c.env.COMMUNITY_MEDIA, `${picturesOf(row!)}${name}`, c.req.raw, { cacheControl: "private, no-cache", defaultContentType: "image/jpeg" }) : null
    return file ?? notFound(c)
  })
  .patch("/:id/lines/:seq", requireHumanAuth(), async (c) => {
    const [body, error] = await parse(c, MeetingLineUpdateRequestSchema)
    if (error) return error
    const db = getPrimaryDb(c.env.DB)
    const row = await owned(c, db)
    const line = row && /^\d{1,9}$/.test(c.req.param("seq")) ? await meetings.editLine(db, row.id, Number(c.req.param("seq")), body) : null
    if (!line) return notFound(c)
    await changed(c, row!.id)
    return c.json({ line })
  })
  /** Records a decision. It does not send, change or start anything. */
  .post("/:id/notes/:key/confirm", requireHumanAuth(), async (c) => {
    const [body, error] = await parse(c, MeetingConfirmRequestSchema)
    if (error) return error
    const db = getPrimaryDb(c.env.DB)
    const row = await owned(c, db)
    if (!row) return notFound(c)
    const result = await meetings.confirmNote(db, row.id, c.req.param("key"), body)
    if (!result.ok) return result.reason === "missing" ? notFound(c) : c.json({ error: "this note has changed" }, 409)
    await changed(c, row.id)
    return c.json({ note: result.note })
  })
  /** Gives the bot the work in its normal chat, in the owner's name and with its normal rights. */
  .post("/:id/notes/:key/hand-off", requireHumanAuth(), async (c) => {
    const [body, error] = await parse(c, MeetingHandOffRequestSchema)
    if (error) return error
    const db = getPrimaryDb(c.env.DB)
    const row = await owned(c, db)
    const note = row && (await meetings.notes(db, row.id)).find(({ key, version }) => key === c.req.param("key") && version === body.version)
    if (!note) return notFound(c)
    const channelId = row.botUserId ? await openBotChat(db, row.ownerUserId, row.botUserId) : null
    if (!channelId) return c.json({ error: "bot unavailable" }, 404)
    const sent = await sendToBot(c, db, { ownerUserId: row.ownerUserId, channelId, content: meetingHandOffMessage(row, note), nonce: `${row.id}-${note.key}-${note.version}` })
    return sent.ok ? c.json({ message: { channelId, seq: sent.seq } }, 201) : sent.response
  })
  .delete("/:id", requireHumanAuth(), async (c) => {
    const db = getPrimaryDb(c.env.DB)
    const row = await owned(c, db)
    if (!row) return notFound(c)
    await removePictures(c.env.COMMUNITY_MEDIA, row)
    await meetings.remove(db, row.ownerUserId, row.id)
    await (await live(c, `${c.req.param("id")}/removed`, {}))?.body?.cancel()
    return c.json({ ok: true })
  })
  /** The bot's computer asks what is new. */
  .post("/:id/work", requireCommunityActor(), async (c) => {
    const gate = requireBotActor(c.get("actor")!)
    if (!gate.ok) return gate.response
    const [body, error] = await parse(c, MeetingWorkRequestSchema)
    if (error) return error
    const db = getPrimaryDb(c.env.DB)
    const row = await meetings.get(db, gate.bot.ownerUserId, c.req.param("id"))
    if (!row) return notFound(c)
    if (row.botUserId === gate.bot.userId) return c.json(await leadWork(db, row, gate.bot.userId, body.fresh))
    const help = (await meetings.openHelp(db, row.id)).find(({ botUserId }) => botUserId === gate.bot.userId)
    return c.json((help ? { role: "helper", meeting: about(row), seq: help.seq, question: help.question } : { role: "none", over: true }) satisfies MeetingWork)
  })
  .post("/:id/report", requireCommunityActor(), async (c) => {
    const gate = requireBotActor(c.get("actor")!)
    if (!gate.ok) return gate.response
    const [body, error] = await parse(c, MeetingReportRequestSchema)
    if (error) return error
    const db = getPrimaryDb(c.env.DB)
    const row = await meetings.get(db, gate.bot.ownerUserId, c.req.param("id"))
    if (!row) return notFound(c)
    if (body.role === "lead") {
      if (!await saveLeadReply(db, row, gate.bot.userId, body)) return c.json({ error: "another bot has taken over" }, 409)
    } else {
      if (!(await meetings.openHelp(db, row.id)).some(({ seq, botUserId }) => seq === body.to && botUserId === gate.bot.userId)) return c.json({ error: "nobody is waiting for this" }, 409)
      await meetings.addLine(db, row.id, { kind: "helped", sourceId: `helped:${body.to}`, toSeq: body.to, botUserId: gate.bot.userId, text: body.text })
    }
    await changed(c, row.id)
    return c.json({ ok: true })
  })
