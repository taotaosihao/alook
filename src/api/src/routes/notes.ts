import { Hono, type Context } from "hono"
import {
  COMMUNITY_RESOURCE_CONTRACT_VERSION,
  NOTE_VIEWS,
  NoteAddRequestSchema,
  NoteBotRequestSchema,
  NoteCaptureRequestSchema,
  NoteUpdateRequestSchema,
  noteAgainMessage,
  noteCaptureMessage,
  noteOriginal,
  noteTidyMessage,
  createLogger,
  sectionTitle,
  type NoteView,
} from "@alook/shared"
import { queries, type Database } from "@alook/shared/db"
import { requireCommunityActor, requireHumanAuth } from "../middleware/auth"
import { getDb, getPrimaryDb } from "../services/db"
import { withIdempotency } from "../services/idempotency"
import { handleHumanSend } from "../services/message-send"
import { scheduleOwnerUserId } from "../services/schedule"
import type { AppEnv } from "../types"
import { makeMessageSendDeps, parseValidatedJsonBody, requireBotActor } from "./route-helpers"

const log = createLogger({ service: "api-notes" })

async function sendToBot(
  c: Context<AppEnv>,
  db: Database,
  input: { ownerUserId: string; channelId: string; content: string; nonce: string; attachments?: string[] },
): Promise<{ ok: true; seq: number } | { ok: false; response: Response }> {
  let response: Response
  try {
    response = await handleHumanSend(
      makeMessageSendDeps(c, db),
      input.ownerUserId,
      { id: input.channelId },
      { content: input.content, nonce: input.nonce, attachments: input.attachments ?? [] },
      COMMUNITY_RESOURCE_CONTRACT_VERSION,
    )
  } catch (err) {
    log.warn("note_message_failed", { err })
    return { ok: false, response: c.json({ error: "could not reach the bot" }, 503) }
  }
  if (!response.ok) return { ok: false, response }
  const { message } = await response.json() as { message: { seq: number } }
  return { ok: true, seq: message.seq }
}

async function openBotChat(db: Database, ownerUserId: string, botId: string): Promise<string | null> {
  if (!await queries.communityBot.getBotOwnedBy(db, botId, ownerUserId)) return null
  return (await queries.communityDm.createOrGetDM(db, { userId1: ownerUserId, userId2: botId })).id
}

export const notesRoutes = new Hono<AppEnv>()
  .get("/", requireCommunityActor({ allowWorkThreadMachine: true }), async (c) => {
    const view = c.req.query("view") ?? "all"
    const tag = c.req.query("tag")?.trim()
    const query = c.req.query("q")?.trim()
    const cursor = c.req.query("cursor")
    const [at, id, ...rest] = cursor?.split("|") ?? []
    if (!NOTE_VIEWS.includes(view as NoteView)) return c.json({ error: "invalid view" }, 400)
    if ((tag?.length ?? 0) > 30 || (query?.length ?? 0) > 200) return c.json({ error: "search text is too long" }, 400)
    if (cursor && (!/^\d{1,15}$/.test(at ?? "") || !id || id.length > 100 || rest.length > 0)) return c.json({ error: "invalid cursor" }, 400)
    return c.json(await queries.communityNote.list(getDb(c.env.DB), scheduleOwnerUserId(c.get("actor")!), {
      view: view as NoteView, tag, query, cursor: cursor ? { at: Number(at), id: id! } : undefined,
    }))
  })
  .get("/tags", requireCommunityActor({ allowWorkThreadMachine: true }), async (c) =>
    c.json({ tags: await queries.communityNote.tags(getDb(c.env.DB), scheduleOwnerUserId(c.get("actor")!)) }))
  .post("/", requireCommunityActor(), async (c) => {
    const gate = requireBotActor(c.get("actor")!)
    if (!gate.ok) return gate.response
    return withIdempotency(c.req.raw, { resolveDb: () => getPrimaryDb(c.env.DB), userId: gate.bot.userId, routeScope: "/api/community/notes" }, async () => {
      const [body, error] = await parseValidatedJsonBody(c.req.raw, NoteAddRequestSchema, "invalid note", "invalid JSON")
      if (error) return error
      const db = getPrimaryDb(c.env.DB)
      if (!await queries.communityBot.getBotOwnedBy(db, gate.bot.userId, gate.bot.ownerUserId)) return c.json({ error: "bot unavailable" }, 403)
      const note = await queries.communityNote.add(db, { ...body, ownerUserId: gate.bot.ownerUserId, botUserId: gate.bot.userId, state: "ready" })
      return c.json({ note: queries.communityNote.presentNote(note) }, 201)
    })
  })
  .post("/capture", requireHumanAuth(), async (c) => {
    const owner = c.get("humanAuth")!.userId
    return withIdempotency(c.req.raw, { resolveDb: () => getPrimaryDb(c.env.DB), userId: owner, routeScope: "/api/community/notes/capture" }, async () => {
      const [body, error] = await parseValidatedJsonBody(c.req.raw, NoteCaptureRequestSchema, "invalid note", "invalid JSON")
      if (error) return error
      const db = getPrimaryDb(c.env.DB)
      const channelId = await openBotChat(db, owner, body.botId)
      if (!channelId) return c.json({ error: "bot unavailable" }, 404)
      const saved = await queries.communityNote.add(db, {
        ownerUserId: owner, botUserId: body.botId, state: "organizing",
        kind: body.source?.url ? "bookmark" : "note",
        sourceTitle: sectionTitle(body.source?.app, body.source?.title) || null,
        sourceUrl: body.source?.url ?? null,
        original: noteOriginal(body),
      })
      const sent = await sendToBot(c, db, {
        ownerUserId: owner, channelId, content: noteCaptureMessage(saved.id, body), nonce: saved.id, attachments: body.attachments,
      })
      const note = sent.ok
        ? await queries.communityNote.delivered(db, owner, saved.id, { botUserId: body.botId, channelId, messageSeq: sent.seq })
        : saved
      return c.json({ note: queries.communityNote.presentNote(note ?? saved) }, 201)
    })
  })
  .post("/tidy", requireHumanAuth(), async (c) => {
    const owner = c.get("humanAuth")!.userId
    const [body, error] = await parseValidatedJsonBody(c.req.raw, NoteBotRequestSchema, "invalid request", "invalid JSON")
    if (error) return error
    const db = getPrimaryDb(c.env.DB)
    const channelId = body.botId ? await openBotChat(db, owner, body.botId) : null
    if (!channelId) return c.json({ error: "bot unavailable" }, 404)
    const sent = await sendToBot(c, db, { ownerUserId: owner, channelId, content: noteTidyMessage(), nonce: `notes-tidy-${crypto.randomUUID()}` })
    return sent.ok ? c.json({ message: { channelId, seq: sent.seq } }, 201) : sent.response
  })
  .get("/:id", requireCommunityActor({ allowWorkThreadMachine: true }), async (c) => {
    const note = await queries.communityNote.get(getDb(c.env.DB), scheduleOwnerUserId(c.get("actor")!), c.req.param("id"))
    return note ? c.json({ note: queries.communityNote.presentNote(note) }) : c.json({ error: "note not found" }, 404)
  })
  .patch("/:id", requireCommunityActor(), async (c) => {
    const [body, error] = await parseValidatedJsonBody(c.req.raw, NoteUpdateRequestSchema, "invalid note update", "invalid JSON")
    if (error) return error
    const note = await queries.communityNote.update(getPrimaryDb(c.env.DB), scheduleOwnerUserId(c.get("actor")!), c.req.param("id"), body)
    return note ? c.json({ note: queries.communityNote.presentNote(note) }) : c.json({ error: "note not found" }, 404)
  })
  .post("/:id/organize", requireHumanAuth(), async (c) => {
    const owner = c.get("humanAuth")!.userId
    const [body, error] = await parseValidatedJsonBody(c.req.raw, NoteBotRequestSchema, "invalid request", "invalid JSON")
    if (error) return error
    const db = getPrimaryDb(c.env.DB)
    const note = await queries.communityNote.get(db, owner, c.req.param("id"))
    if (!note) return c.json({ error: "note not found" }, 404)
    const botId = body.botId ?? note.botUserId
    const channelId = botId ? await openBotChat(db, owner, botId) : null
    if (!botId || !channelId) return c.json({ error: "bot unavailable" }, 404)
    const sent = await sendToBot(c, db, { ownerUserId: owner, channelId, content: noteAgainMessage(note.id), nonce: `${note.id}-${crypto.randomUUID()}` })
    if (!sent.ok) return sent.response
    await queries.communityNote.reopen(db, owner, note.id)
    const updated = await queries.communityNote.delivered(db, owner, note.id, { botUserId: botId, channelId, messageSeq: sent.seq })
    return updated ? c.json({ note: queries.communityNote.presentNote(updated) }) : c.json({ error: "note not found" }, 404)
  })
  .delete("/:id", requireHumanAuth(), async (c) => {
    const removed = await queries.communityNote.remove(getPrimaryDb(c.env.DB), c.get("humanAuth")!.userId, c.req.param("id"))
    return removed ? c.json({ ok: true }) : c.json({ error: "note not found" }, 404)
  })
