import { isQuietMessageType } from "@alook/shared/call-quick"
import { queries, type Database } from "@alook/shared/db"

const MESSAGES = 20
const MESSAGE_CHARS = 500

/** The end of the chat between a bot and its owner: the record that calls, screen work and the bot share. */
export async function recentOwnerChat(db: Database, ownerUserId: string, botUserId: string): Promise<{ lines: string[]; ownerSeq: number | null }> {
  const chat = await queries.communityDm.getDMBetween(db, ownerUserId, botUserId)
  if (!chat) return { lines: [], ownerSeq: null }
  const messages = await queries.communityMessage.listMessages(db, { channelId: chat.id, limit: MESSAGES })
  const kept = messages.filter((message) => message.type !== "system" && !message.deletedAt && message.content?.trim())
  const latest = messages.find((message) => message.authorId === ownerUserId && !isQuietMessageType(message.type))
  return {
    lines: kept.reverse().map((message) =>
      `${message.authorId === ownerUserId ? "Owner" : "You"}: ${message.content!.replace(/\s+/g, " ").trim().slice(0, MESSAGE_CHARS)}`),
    ownerSeq: latest?.seq ?? null,
  }
}
