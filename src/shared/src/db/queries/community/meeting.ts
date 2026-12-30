import { and, asc, desc, eq, gt, lt, ne, notExists, notInArray, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { nanoid } from "nanoid";
import type { Database } from "../..";
import { communityMeeting as meeting, communityMeetingLine as line, communityMeetingNote as note } from "../../community-meeting-schema";
import type { MeetingDetail, MeetingLine, MeetingLineKind, MeetingNote, MeetingNoteChange, MeetingState, MeetingSummary } from "../../../community/meeting";

export type StoredMeeting = typeof meeting.$inferSelect;
export const MEETING_PAGE_SIZE = 30;
const LINE_PAGE_SIZE = 500;
const iso = (at: number) => new Date(at).toISOString();

export const presentMeeting = (row: StoredMeeting): MeetingSummary => ({
  id: row.id, title: row.title, botId: row.botUserId, state: row.state, createdAt: iso(row.createdAtMs), endedAt: row.endedAtMs === null ? null : iso(row.endedAtMs),
});
export const presentMeetingDetail = (row: StoredMeeting, notes: MeetingNote[]): MeetingDetail => ({
  ...presentMeeting(row), projectPath: row.projectPath, language: row.language, transcriberId: row.transcriberId, consentAt: iso(row.consentAtMs), speakers: row.speakers, notes,
});
const presentLine = (row: typeof line.$inferSelect): MeetingLine => ({
  seq: row.seq, rev: row.rev, kind: row.kind, speaker: row.speaker, botId: row.botUserId, toSeq: row.toSeq, startMs: row.startMs, endMs: row.endMs, text: row.text, edited: row.edited, createdAt: iso(row.createdAtMs),
});
const presentNote = (row: typeof note.$inferSelect): MeetingNote => ({
  key: row.key, version: row.version, kind: row.kind, text: row.text, basis: row.basis, author: row.author, confirmedAt: row.confirmedAtMs === null ? null : iso(row.confirmedAtMs), createdAt: iso(row.createdAtMs),
});

export async function create(db: Database, input: Pick<StoredMeeting, "ownerUserId" | "title" | "projectPath" | "language" | "transcriberId"> & { botUserId: string }, now = Date.now()): Promise<StoredMeeting> {
  const rows = await db.insert(meeting).values({ id: `meet_${nanoid()}`, ...input, state: "recording", speakers: {}, consentAtMs: now, createdAtMs: now }).returning();
  return rows[0]!;
}
export async function get(db: Database, ownerUserId: string, id: string): Promise<StoredMeeting | null> {
  const rows = await db.select().from(meeting).where(and(eq(meeting.id, id), eq(meeting.ownerUserId, ownerUserId))).limit(1);
  return rows[0] ?? null;
}
export async function list(db: Database, ownerUserId: string, cursor?: { at: number; id: string }) {
  const rows = await db.select().from(meeting).where(and(
    eq(meeting.ownerUserId, ownerUserId),
    cursor ? lt(sql`(${meeting.createdAtMs}, ${meeting.id})`, sql`(${cursor.at}, ${cursor.id})`) : undefined,
  )).orderBy(desc(meeting.createdAtMs), desc(meeting.id)).limit(MEETING_PAGE_SIZE + 1);
  const page = rows.slice(0, MEETING_PAGE_SIZE);
  const last = page.at(-1);
  return { meetings: page.map(presentMeeting), nextCursor: rows.length > MEETING_PAGE_SIZE && last ? `${last.createdAtMs}|${last.id}` : null };
}
/** An ended meeting is not started again. */
export async function update(db: Database, ownerUserId: string, id: string, input: { botUserId?: string; speakers?: Record<string, string>; state?: MeetingState }, now = Date.now()): Promise<StoredMeeting | null> {
  const rows = await db.update(meeting).set({
    ...input,
    ...(input.state === "ended" ? { endedAtMs: now } : {}),
    // A bot that takes over has read nothing yet.
    ...(input.botUserId ? { readRev: sql`CASE WHEN ${meeting.botUserId} IS ${input.botUserId} THEN ${meeting.readRev} ELSE 0 END` } : {}),
  })
    .where(and(eq(meeting.id, id), eq(meeting.ownerUserId, ownerUserId), input.state ? ne(meeting.state, "ended") : undefined)).returning();
  return rows[0] ?? null;
}
export async function remove(db: Database, ownerUserId: string, id: string): Promise<boolean> {
  const rows = await db.delete(meeting).where(and(eq(meeting.id, id), eq(meeting.ownerUserId, ownerUserId))).returning({ id: meeting.id });
  return rows.length > 0;
}

const nextOf = (column: typeof line.seq | typeof line.rev, meetingId: string): SQL<number> =>
  sql<number>`(SELECT coalesce(max(${sql.identifier(column.name)}), 0) + 1 FROM ${line} WHERE meeting_id = ${meetingId})`;

export interface NewMeetingLine {
  kind: MeetingLineKind;
  /** The same line written again changes it instead of adding one. */
  sourceId: string;
  text: string;
  speaker?: string | null;
  botUserId?: string;
  toSeq?: number;
  startMs?: number;
  endMs?: number;
}
const insertLine = (db: Database, meetingId: string, input: NewMeetingLine, now: number) =>
  db.insert(line).values({
    ...input, meetingId, seq: nextOf(line.seq, meetingId), rev: nextOf(line.rev, meetingId),
    startMs: input.startMs === undefined ? null : Math.round(input.startMs), endMs: input.endMs === undefined ? null : Math.round(input.endMs), createdAtMs: now,
  }).onConflictDoUpdate({
    target: [line.meetingId, line.sourceId],
    set: { text: sql`excluded.text`, speaker: sql`excluded.speaker`, startMs: sql`excluded.start_ms`, endMs: sql`excluded.end_ms`, rev: nextOf(line.rev, meetingId) },
    // What the owner corrected stays, and nothing changes for the same text.
    setWhere: sql`${line.edited} = 0 AND (${line.text} <> excluded.text OR ${line.speaker} IS NOT excluded.speaker)`,
  }).returning();
/** Null when nothing changed. */
export async function addLine(db: Database, meetingId: string, input: NewMeetingLine, now = Date.now()): Promise<MeetingLine | null> {
  const rows = await insertLine(db, meetingId, input, now);
  return rows[0] ? presentLine(rows[0]) : null;
}
export async function lines(db: Database, meetingId: string, afterRev: number, limit = LINE_PAGE_SIZE): Promise<{ lines: MeetingLine[]; more: boolean }> {
  const rows = await db.select().from(line).where(and(eq(line.meetingId, meetingId), gt(line.rev, afterRev))).orderBy(asc(line.rev)).limit(limit + 1);
  return { lines: rows.slice(0, limit).map(presentLine), more: rows.length > limit };
}
export async function newestRev(db: Database, meetingId: string): Promise<number> {
  const rows = await db.select({ rev: line.rev }).from(line).where(eq(line.meetingId, meetingId)).orderBy(desc(line.rev)).limit(1);
  return rows[0]?.rev ?? 0;
}
export async function editLine(db: Database, meetingId: string, seq: number, input: { text?: string; speaker?: string }): Promise<MeetingLine | null> {
  const rows = await db.update(line).set({ ...input, edited: true, rev: nextOf(line.rev, meetingId) })
    .where(and(eq(line.meetingId, meetingId), eq(line.seq, seq), eq(line.kind, "speech"))).returning();
  return rows[0] ? presentLine(rows[0]) : null;
}

export async function notes(db: Database, meetingId: string): Promise<MeetingNote[]> {
  const rows = await db.select().from(note).where(eq(note.meetingId, meetingId)).orderBy(asc(note.createdAtMs), asc(note.key), asc(note.version));
  return rows.map(presentNote);
}
const newestVersion = (meetingId: string, key: string) =>
  sql<number>`(SELECT max(version) FROM ${note} WHERE meeting_id = ${meetingId} AND ${sql.identifier("key")} = ${key})`;
/** Adds a version only when something differs from the newest one. */
const insertNote = (db: Database, meetingId: string, { key, ...input }: MeetingNoteChange, now: number) => {
  // The project's facts need a source. Without one it is still to be checked.
  const kind = input.kind === "finding" && input.basis.length === 0 ? "checking" : input.kind;
  const basis = JSON.stringify(input.basis);
  return db.insert(note).select(sql`SELECT ${meetingId}, ${key}, coalesce(${newestVersion(meetingId, key)}, 0) + 1, ${kind}, ${input.text}, ${basis}, 'bot', NULL, ${now}
    WHERE NOT EXISTS (SELECT 1 FROM ${note} WHERE meeting_id = ${meetingId} AND ${sql.identifier("key")} = ${key} AND version = ${newestVersion(meetingId, key)} AND kind = ${kind} AND text = ${input.text} AND basis = ${basis})`);
};
export type ConfirmResult = { ok: true; note: MeetingNote } | { ok: false; reason: "missing" | "changed" };
/** Records the owner's decision on exactly what was seen, and tells the bot through the timeline. */
export async function confirmNote(db: Database, meetingId: string, key: string, input: { version: number; text?: string }, now = Date.now()): Promise<ConfirmResult> {
  const isNewest = and(eq(note.meetingId, meetingId), eq(note.key, key), eq(note.version, input.version), eq(note.version, newestVersion(meetingId, key)));
  const seen = (await db.select().from(note).where(and(eq(note.meetingId, meetingId), eq(note.key, key))).orderBy(desc(note.version)).limit(1))[0];
  if (!seen) return { ok: false, reason: "missing" };
  if (seen.version !== input.version) return { ok: false, reason: "changed" };
  const rewritten = input.text !== undefined && input.text !== seen.text;
  const saved = rewritten
    ? await db.insert(note).values({ ...seen, version: seen.version + 1, text: input.text!, author: "owner", confirmedAtMs: now, createdAtMs: now }).onConflictDoNothing().returning()
    : await db.update(note).set({ confirmedAtMs: now }).where(isNewest).returning();
  if (!saved[0]) return { ok: false, reason: "changed" };
  await addLine(db, meetingId, { kind: "confirmed", sourceId: `confirmed:${key}:${saved[0].version}`, text: `${key}：${saved[0].text}` }, now);
  return { ok: true, note: presentNote(saved[0]) };
}

/** Everything one reply of the bot in charge changes, all of it or nothing. False when another bot has taken over or the reply is late. */
export async function saveReply(db: Database, row: Pick<StoredMeeting, "id" | "ownerUserId">, input: { botUserId: string; upTo: number; notes: MeetingNoteChange[]; lines: NewMeetingLine[] }, now = Date.now()): Promise<boolean> {
  const current = await get(db, row.ownerUserId, row.id);
  if (!current || current.botUserId !== input.botUserId || current.readRev > input.upTo) return false;
  await db.batch([
    db.update(meeting).set({ readRev: input.upTo }).where(and(eq(meeting.id, row.id), eq(meeting.ownerUserId, row.ownerUserId), eq(meeting.botUserId, input.botUserId))),
    ...input.notes.map((change) => insertNote(db, row.id, change, now)),
    ...input.lines.map((added) => insertLine(db, row.id, added, now)),
  ]);
  return true;
}

export async function picture(db: Database, meetingId: string, seq: number): Promise<string | null> {
  const rows = await db.select({ name: line.text }).from(line).where(and(eq(line.meetingId, meetingId), eq(line.seq, seq), eq(line.kind, "picture"))).limit(1);
  return rows[0]?.name ?? null;
}
/** Questions to other bots that have no answer yet. */
export async function openHelp(db: Database, meetingId: string): Promise<Array<{ seq: number; botUserId: string; question: string; createdAtMs: number }>> {
  const reply = alias(line, "reply");
  const rows = await db.select({ seq: line.seq, botUserId: line.botUserId, question: line.text, createdAtMs: line.createdAtMs }).from(line).where(and(
    eq(line.meetingId, meetingId), eq(line.kind, "help"),
    notExists(db.select({ one: sql`1` }).from(reply).where(and(eq(reply.meetingId, meetingId), eq(reply.sourceId, sql`'helped:' || ${line.seq}`)))),
  )).orderBy(asc(line.seq)).limit(20);
  return rows.flatMap((row) => row.botUserId ? [{ ...row, botUserId: row.botUserId }] : []);
}
/** The bots that have something to do. What the bot in charge wrote itself is nothing new to it, and a picture waits for the next words. */
export async function waitingBots(db: Database, meetingId: string): Promise<{ meeting: StoredMeeting; bots: string[] } | null> {
  const row = (await db.select().from(meeting).where(eq(meeting.id, meetingId)).limit(1))[0];
  if (!row) return null;
  const [unread, help] = await Promise.all([
    db.select({ rev: line.rev }).from(line).where(and(eq(line.meetingId, meetingId), gt(line.rev, row.readRev), notInArray(line.kind, ["answer", "help", "picture"]))).limit(1),
    openHelp(db, meetingId),
  ]);
  return { meeting: row, bots: [...new Set([...(row.botUserId && unread.length > 0 ? [row.botUserId] : []), ...help.map(({ botUserId }) => botUserId)])] };
}
