import { CALL_RECORD_MESSAGE_TYPE, CallQuickRequestSchema, CallRecordRequestSchema, LOOKUP_TIMEOUT_MS, MachineTunnelResFrameSchema, callRecordText, createLogger, meetingRuntime, type LookupCommand } from "@alook/shared"
import { getQuickModel, streamQuickAnswer } from "@alook/shared/call-model"
import { PhoneCallTaskSchema, PhoneLookupRequestSchema } from "@alook/shared/call-phone"
import { CALL_MAX_BOTS, type CallPreparation } from "@alook/shared/call-live"
import { queries } from "@alook/shared/db"
import { Hono } from "hono"
import { requireHumanAuth } from "../middleware/auth"
import { getDb, getPrimaryDb } from "../services/db"
import { createCommunityMessage } from "../services/message-create"
import { recentOwnerChat } from "../services/owner-chat"
import { checkRateLimit } from "../services/rate-limit"
import { wsDoFetch } from "../services/ws-do-client"
import { openBotChat } from "./bot-chat"
import type { AppEnv } from "../types"
import { makeMessageSendDeps, parseValidatedJsonBody } from "./route-helpers"
import { z } from "zod"

const log = createLogger({ service: "api-community-calls-routes" })

/** With only the bot of the call when the others cannot be read. */
async function callBots(env: AppEnv["Bindings"], ownerUserId: string, bot: { id: string; name: string }): Promise<NonNullable<CallPreparation["bots"]>> {
  try {
    return (await queries.communityDefaultBot.callable(getDb(env.DB), ownerUserId, bot.id, CALL_MAX_BOTS))
      .map(({ id, name, keeper }) => ({ id, name, ...(keeper ? { keeper: true as const } : {}) }))
  } catch (cause) {
    log.warn("call_bots_failed", { cause: cause instanceof Error ? cause.message : String(cause) })
    return [{ id: bot.id, name: bot.name }]
  }
}

/** A call goes on without it. */
async function callMemory(env: AppEnv["Bindings"], ownerUserId: string): Promise<string> {
  try {
    return await queries.communityNote.forCalls(getDb(env.DB), ownerUserId)
  } catch (cause) {
    log.warn("call_memory_failed", { cause: cause instanceof Error ? cause.message : String(cause) })
    return ""
  }
}

const BotRequestSchema = z.object({ botUserId: z.string().min(1).max(100) })
const CallSessionRequestSchema = BotRequestSchema.extend({
  /** For speaking to somebody else on the phone, in the owner's name. */
  phone: PhoneCallTaskSchema.optional(),
})

export const callsRoutes = new Hono<AppEnv>()
  .post("/session", requireHumanAuth(), async (c) => {
    const [body, error] = await parseValidatedJsonBody(c.req.raw, CallSessionRequestSchema, "invalid call request", "invalid JSON")
    if (error) return error
    const { userId } = c.get("humanAuth")!
    const [bot, rate] = await Promise.all([
      queries.communityBot.getBotOwnedBy(getDb(c.env.DB), body.botUserId, userId),
      checkRateLimit(c.env, "community:callSession", userId),
    ])
    if (!bot) return c.json({ error: "bot not found" }, 404)
    if (!rate.allowed) return c.json({ error: "too many requests" }, 429)
    // Somebody else listens to a phone call, so what the owner keeps for their own calls stays out of it.
    const [memory, bots] = body.phone ? ["", []] : await Promise.all([callMemory(c.env, userId), callBots(c.env, userId, bot)])
    const id = crypto.randomUUID()
    const prepared = await wsDoFetch(c.env, `/calls/${id}/prepare`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ botName: bot.name, phone: body.phone, ...(bots.length > 0 ? { bots } : {}), ...(memory ? { memory } : {}) } satisfies CallPreparation),
    }, { label: "call", type: "prepare" })
    await prepared.body?.cancel()
    if (prepared.status === 501) return c.json({ error: "live calls are not set up" }, 501)
    if (!prepared.ok) return c.json({ error: "call could not start" }, 502)
    return c.json({ id }, 201, { "Cache-Control": "no-store" })
  })
  /** The chat with a bot that gets something to do in a call. */
  .post("/chat", requireHumanAuth(), async (c) => {
    const [body, error] = await parseValidatedJsonBody(c.req.raw, BotRequestSchema, "invalid call request", "invalid JSON")
    if (error) return error
    const channelId = await openBotChat(getPrimaryDb(c.env.DB), c.get("humanAuth")!.userId, body.botUserId)
    return channelId ? c.json({ channelId }) : c.json({ error: "bot not found" }, 404)
  })
  /** Lets the bot look something up for a phone call. Its computer answers, and nothing is stored here. */
  .post("/lookup", requireHumanAuth(), async (c) => {
    const [body, error] = await parseValidatedJsonBody(c.req.raw, PhoneLookupRequestSchema, "invalid call request", "invalid JSON")
    if (error) return error
    const { userId } = c.get("humanAuth")!
    const db = getDb(c.env.DB)
    const [bot, rate] = await Promise.all([
      queries.communityBot.getBotOwnedBy(db, body.botUserId, userId),
      checkRateLimit(c.env, "community:callLookup", userId),
    ])
    if (!bot?.machineId) return c.json({ error: "bot not found" }, 404)
    if (!rate.allowed) return c.json({ error: "too many requests" }, 429)
    if (!meetingRuntime(bot.runtime)) return c.json({ error: "this bot cannot look things up" }, 409)
    const requestId = crypto.randomUUID()
    const { lines } = await recentOwnerChat(db, userId, bot.id)
    try {
      const result = await wsDoFetch(c.env, `/community-machine/by-id/${encodeURIComponent(bot.machineId)}/tunnel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, type: "machine:lookup", requestId, machineId: bot.machineId, ownerUserId: userId, chat: lines } satisfies LookupCommand),
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS + 4_000),
      }, { label: "call-lookup", type: "rpc" })
      const reply = MachineTunnelResFrameSchema.safeParse(await result.json().catch(() => null))
      const lookup = reply.success && reply.data.requestId === requestId ? reply.data.lookup : undefined
      if (lookup?.state === "done") return c.json({ text: lookup.text }, 200, { "Cache-Control": "no-store" })
      if (result.status === 409 || lookup?.state === "unsupported") return c.json({ error: "this bot cannot look things up" }, 409)
      if (result.status === 503) return c.json({ error: "the computer of this bot is offline" }, 503)
    } catch (cause) {
      log.warn("call_lookup_failed", { cause: cause instanceof Error ? cause.message : String(cause) })
    }
    return c.json({ error: "nothing was found" }, 504)
  })
  /** Puts what was answered within a call into the chat, so that the bot knows it later. */
  .post("/record", requireHumanAuth(), async (c) => {
    const [body, error] = await parseValidatedJsonBody(c.req.raw, CallRecordRequestSchema, "invalid call record", "invalid JSON")
    if (error) return error
    const { userId } = c.get("humanAuth")!
    const db = getPrimaryDb(c.env.DB)
    const [bot, rate] = await Promise.all([
      queries.communityBot.getBotOwnedBy(db, body.botUserId, userId),
      checkRateLimit(c.env, "community:msgSend", userId),
    ])
    if (!bot) return c.json({ error: "bot not found" }, 404)
    if (!rate.allowed) return c.json({ error: "too many requests" }, 429)
    const { id: channelId } = await queries.communityDm.createOrGetDM(db, { userId1: userId, userId2: body.botUserId })
    const created = await createCommunityMessage(makeMessageSendDeps(c, db), {
      authorId: userId,
      authorKind: "human",
      target: { kind: "dm", channelId, otherUserId: body.botUserId },
      type: CALL_RECORD_MESSAGE_TYPE,
      body: { content: callRecordText(bot.name, body) },
      clientNonce: body.nonce,
      source: "web",
    })
    if (!created.ok) return c.json({ error: created.error }, created.status as 400)
    return c.json({ ok: true }, 201)
  })
  .post("/quick", requireHumanAuth(), async (c) => {
    const model = getQuickModel(c.env)
    if (!model) return c.json({ error: "quick answers are not set up" }, 501)
    const [body, error] = await parseValidatedJsonBody(c.req.raw, CallQuickRequestSchema, "invalid call request", "invalid JSON")
    if (error) return error
    const { userId } = c.get("humanAuth")!
    // The server owner pays for each answer, so only a bot's owner gets them.
    const [bot, rate] = await Promise.all([
      queries.communityBot.getBotOwnedBy(getDb(c.env.DB), body.botUserId, userId),
      checkRateLimit(c.env, "community:callQuick", userId),
    ])
    if (!bot) return c.json({ error: "bot not found" }, 404)
    if (!rate.allowed) return c.json({ error: "too many requests" }, 429)
    try {
      const memory = await callMemory(c.env, userId)
      const answer = await streamQuickAnswer(model, bot.name, { ...body, memory })
      if (!answer) return c.json({ error: "quick answer took too long" }, 504)
      return c.body(answer, 200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" })
    } catch (cause) {
      log.warn("call_quick_failed", { cause: cause instanceof Error ? cause.message : String(cause) })
      return c.json({ error: "quick answer failed" }, 502)
    }
  })
