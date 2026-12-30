import { COMMUNITY_RESOURCE_CONTRACT_VERSION, createLogger } from "@alook/shared"
import { queries, type Database } from "@alook/shared/db"
import type { Context } from "hono"
import { makeMessageSendDeps } from "./route-helpers"
import type { AppEnv } from "../types"
import { handleHumanSend } from "../services/message-send"

const log = createLogger({ service: "api-bot-chat" })

export async function openBotChat(db: Database, ownerUserId: string, botId: string): Promise<string | null> {
  if (!await queries.communityBot.getBotOwnedBy(db, botId, ownerUserId)) return null
  return (await queries.communityDm.createOrGetDM(db, { userId1: ownerUserId, userId2: botId })).id
}

/** Sends the bot a message in the owner's name. The same nonce is sent only once. */
export async function sendToBot(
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
    log.warn("bot_message_failed", { err })
    return { ok: false, response: c.json({ error: "could not reach the bot" }, 503) }
  }
  if (!response.ok) return { ok: false, response }
  const { message } = await response.json() as { message: { seq: number } }
  return { ok: true, seq: message.seq }
}
