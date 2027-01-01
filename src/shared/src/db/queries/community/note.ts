import { and, desc, eq, isNotNull, isNull, lt, ne, not, or, sql } from "drizzle-orm";
import type { SQLiteUpdateSetSource } from "drizzle-orm/sqlite-core";
import { nanoid } from "nanoid";
import type { Database } from "../..";
import { communityDefaultBot } from "../../community-default-bot-schema";
import { communityNote } from "../../community-note-schema";
import { CALL_MEMORY_MAX } from "../../../community/call-quick";
import { SHARED_NOTE_TAG, type NoteDetail, type NoteKind, type NoteSummary, type NoteTag, type NoteView } from "../../../community/note";

export type StoredNote = typeof communityNote.$inferSelect;
export const NOTE_PAGE_SIZE = 50;
const NOTE_TAG_SCAN = 2000;
const EXCERPT = 280;

const summaryColumns = {
  id: communityNote.id, kind: communityNote.kind, state: communityNote.state, title: communityNote.title,
  tags: communityNote.tags, sourceTitle: communityNote.sourceTitle, sourceUrl: communityNote.sourceUrl,
  archivedAtMs: communityNote.archivedAtMs, botUserId: communityNote.botUserId, channelId: communityNote.channelId,
  messageSeq: communityNote.messageSeq, createdAtMs: communityNote.createdAtMs, updatedAtMs: communityNote.updatedAtMs,
  excerpt: sql<string>`substr(CASE WHEN ${communityNote.content} <> '' THEN ${communityNote.content} ELSE ${communityNote.original} END, 1, ${EXCERPT})`,
};
type SummaryRow = Omit<StoredNote, "ownerUserId" | "content" | "original"> & { excerpt: string };

function presentSummary(row: SummaryRow): NoteSummary {
  return {
    id: row.id, kind: row.kind, state: row.state, title: row.title, excerpt: row.excerpt, tags: row.tags,
    sourceTitle: row.sourceTitle, sourceUrl: row.sourceUrl, archived: row.archivedAtMs !== null, botId: row.botUserId,
    message: row.channelId !== null && row.messageSeq !== null ? { channelId: row.channelId, seq: row.messageSeq } : null,
    createdAt: new Date(row.createdAtMs).toISOString(), updatedAt: new Date(row.updatedAtMs).toISOString(),
  };
}
export function presentNote(row: StoredNote): NoteDetail {
  return { ...presentSummary({ ...row, excerpt: (row.content || row.original).slice(0, EXCERPT) }), content: row.content, original: row.original };
}

export async function list(db: Database, ownerUserId: string, input: { view: NoteView; tag?: string; query?: string; cursor?: { at: number; id: string } }) {
  const query = input.query?.toLowerCase();
  // D1 limits LIKE patterns to 50 bytes, so text is matched with instr.
  const contains = (column: typeof communityNote.title | typeof communityNote.content | typeof communityNote.tags | typeof communityNote.original | typeof communityNote.sourceTitle | typeof communityNote.sourceUrl) =>
    sql`instr(lower(${column}), ${query}) > 0`;
  const rows = await db.select(summaryColumns).from(communityNote).where(and(
    eq(communityNote.ownerUserId, ownerUserId),
    input.view === "archived" ? isNotNull(communityNote.archivedAtMs) : isNull(communityNote.archivedAtMs),
    input.view === "note" || input.view === "bookmark" ? eq(communityNote.kind, input.view) : undefined,
    input.tag ? sql`instr(${communityNote.tags}, ${JSON.stringify(input.tag)}) > 0` : undefined,
    query ? or(contains(communityNote.title), contains(communityNote.content), contains(communityNote.tags), contains(communityNote.original), contains(communityNote.sourceTitle), contains(communityNote.sourceUrl)) : undefined,
    input.cursor ? lt(sql`(${communityNote.createdAtMs}, ${communityNote.id})`, sql`(${input.cursor.at}, ${input.cursor.id})`) : undefined,
  )).orderBy(desc(communityNote.createdAtMs), desc(communityNote.id)).limit(NOTE_PAGE_SIZE + 1);
  const page = rows.slice(0, NOTE_PAGE_SIZE);
  const last = page.at(-1);
  return { notes: page.map(presentSummary), nextCursor: rows.length > NOTE_PAGE_SIZE && last ? `${last.createdAtMs}|${last.id}` : null };
}
export async function tags(db: Database, ownerUserId: string): Promise<NoteTag[]> {
  const rows = await db.select({ tags: communityNote.tags }).from(communityNote)
    .where(and(eq(communityNote.ownerUserId, ownerUserId), isNull(communityNote.archivedAtMs)))
    .orderBy(desc(communityNote.createdAtMs), desc(communityNote.id)).limit(NOTE_TAG_SCAN);
  const counts = new Map<string, number>();
  for (const row of rows) for (const tag of row.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}
const isShared = sql`instr(${communityNote.tags}, ${JSON.stringify(SHARED_NOTE_TAG)}) > 0`;
/** What the owner lets their bots and calls know about them. There is one such note. */
export async function forCalls(db: Database, ownerUserId: string): Promise<string> {
  const rows = await db.select({ content: communityNote.content }).from(communityNote).where(and(
    eq(communityNote.ownerUserId, ownerUserId), isNull(communityNote.archivedAtMs), isShared,
  )).orderBy(desc(communityNote.updatedAtMs), desc(communityNote.id)).limit(1);
  return (rows[0]?.content.trim() ?? "").slice(0, CALL_MEMORY_MAX).replace(/[\uD800-\uDBFF]$/, "");
}
/** Takes the tag off all other notes while this one has it, so that one is left. */
const shareOnly = (db: Database, ownerUserId: string, id: string) => db.update(communityNote)
  .set({ tags: sql`(SELECT json_group_array(value) FROM json_each(${communityNote.tags}) WHERE value <> ${SHARED_NOTE_TAG})` })
  .where(and(eq(communityNote.ownerUserId, ownerUserId), ne(communityNote.id, id), isShared, sql`EXISTS (SELECT 1 FROM community_notes mine WHERE mine.id = ${id} AND mine.owner_user_id = ${ownerUserId} AND instr(mine.tags, ${JSON.stringify(SHARED_NOTE_TAG)}) > 0)`));
export async function get(db: Database, ownerUserId: string, id: string): Promise<StoredNote | null> {
  const rows = await db.select().from(communityNote).where(and(eq(communityNote.ownerUserId, ownerUserId), eq(communityNote.id, id))).limit(1);
  return rows[0] ?? null;
}
export async function add(db: Database, input: {
  ownerUserId: string; botUserId: string; channelId?: string; kind: NoteKind; state: "organizing" | "ready";
  title?: string; content?: string; tags?: string[]; sourceTitle?: string | null; sourceUrl?: string | null; original?: string;
}, now = Date.now()): Promise<StoredNote> {
  const rows = await db.insert(communityNote).values({ id: `note_${nanoid()}`, ...input, tags: input.tags ?? [], createdAtMs: now, updatedAtMs: now }).returning();
  return rows[0]!;
}
export async function update(db: Database, ownerUserId: string, id: string, input: {
  title?: string; content?: string; kind?: NoteKind; tags?: string[]; sourceUrl?: string | null; archived?: boolean;
}, bot?: { id: string; shared: boolean }, now = Date.now()): Promise<StoredNote | null> {
  const { archived, ...fields } = input;
  const patch: SQLiteUpdateSetSource<typeof communityNote> = { ...fields, updatedAtMs: now };
  if (archived !== undefined) patch.archivedAtMs = archived ? now : null;
  if (fields.title !== undefined || fields.content !== undefined) patch.state = "ready";
  const change = db.update(communityNote).set(patch).where(and(
    eq(communityNote.ownerUserId, ownerUserId), eq(communityNote.id, id),
    // The owner may have shared the note, or chosen another default bot, since the bot was let through.
    bot && (bot.shared ? and(isShared, sql`EXISTS (SELECT 1 FROM ${communityDefaultBot} WHERE ${communityDefaultBot.ownerUserId} = ${ownerUserId} AND ${communityDefaultBot.botUserId} = ${bot.id})`) : not(isShared)),
  )).returning();
  // In one go, so that two at the same moment do not switch each other off.
  const [rows] = fields.tags?.includes(SHARED_NOTE_TAG) ? await db.batch([change, shareOnly(db, ownerUserId, id)]) : [await change];
  return rows[0] ?? null;
}
export async function delivered(db: Database, ownerUserId: string, id: string, input: { botUserId: string; channelId: string; messageSeq: number }): Promise<StoredNote | null> {
  const rows = await db.update(communityNote).set(input).where(and(eq(communityNote.ownerUserId, ownerUserId), eq(communityNote.id, id))).returning();
  return rows[0] ?? null;
}
export async function reopen(db: Database, ownerUserId: string, id: string, now = Date.now()): Promise<void> {
  await db.update(communityNote).set({ state: "organizing", updatedAtMs: now }).where(and(eq(communityNote.ownerUserId, ownerUserId), eq(communityNote.id, id)));
}
export async function remove(db: Database, ownerUserId: string, id: string): Promise<boolean> {
  const rows = await db.delete(communityNote).where(and(eq(communityNote.ownerUserId, ownerUserId), eq(communityNote.id, id))).returning({ id: communityNote.id });
  return rows.length > 0;
}
