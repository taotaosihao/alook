import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../..";
import { communityDefaultBot } from "../../community-default-bot-schema";
import { communityBotBinding } from "../../community-machine-schema";
import { user } from "../../schema";

/** Null when the owner has not chosen one, or the bot is gone. */
export async function get(db: Database, ownerUserId: string): Promise<string | null> {
  const rows = await db.select({ id: user.id }).from(communityDefaultBot)
    .innerJoin(user, and(eq(user.id, communityDefaultBot.botUserId), eq(user.ownerUserId, ownerUserId), isNull(user.deletedAt)))
    .where(eq(communityDefaultBot.ownerUserId, ownerUserId)).limit(1);
  return rows[0]?.id ?? null;
}

/** The caller has checked that the bot belongs to the owner. */
export async function set(db: Database, ownerUserId: string, botUserId: string, now = Date.now()): Promise<void> {
  await db.insert(communityDefaultBot).values({ ownerUserId, botUserId, updatedAtMs: now })
    .onConflictDoUpdate({ target: communityDefaultBot.ownerUserId, set: { botUserId, updatedAtMs: now } });
}

/** Like `set`, but only while there is none. Returns who it is. */
export async function setFirst(db: Database, ownerUserId: string, botUserId: string, now = Date.now()): Promise<string | null> {
  await db.insert(communityDefaultBot).values({ ownerUserId, botUserId, updatedAtMs: now }).onConflictDoUpdate({
    target: communityDefaultBot.ownerUserId, set: { botUserId, updatedAtMs: now },
    setWhere: sql`NOT EXISTS (SELECT 1 FROM ${user} WHERE ${user.id} = ${communityDefaultBot.botUserId} AND ${user.deletedAt} IS NULL)`,
  });
  return get(db, ownerUserId);
}

/** Who can get work in a call: `first`, then the other bots that are switched on. */
export async function callable(db: Database, ownerUserId: string, first: string, limit: number): Promise<{ id: string; name: string; keeper: boolean }[]> {
  const rows = await db.select({ id: user.id, name: user.name, keeper: sql<number>`${communityDefaultBot.botUserId} IS NOT NULL` }).from(user)
    .innerJoin(communityBotBinding, eq(communityBotBinding.userId, user.id))
    .leftJoin(communityDefaultBot, and(eq(communityDefaultBot.ownerUserId, ownerUserId), eq(communityDefaultBot.botUserId, user.id)))
    .where(and(eq(user.isBot, true), eq(user.ownerUserId, ownerUserId), isNull(user.deletedAt), sql`(${communityBotBinding.isActive} = 1 OR ${user.id} = ${first})`))
    .orderBy(sql`${user.id} <> ${first}`, asc(user.name), asc(user.id)).limit(limit);
  return rows.map(({ id, name, keeper }) => ({ id, name, keeper: Boolean(keeper) }));
}
