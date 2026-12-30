import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { MeetingBasis, MeetingLineKind, MeetingNoteKind, MeetingState } from "../community/meeting";
import { user } from "./schema";

export const communityMeeting = sqliteTable("community_meetings", {
  id: text("id").primaryKey(),
  ownerUserId: text("owner_user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  botUserId: text("bot_user_id").references(() => user.id, { onDelete: "set null" }),
  title: text("title").notNull().default(""),
  projectPath: text("project_path").notNull().default(""),
  language: text("language").notNull(),
  transcriberId: text("transcriber_id").notNull(),
  state: text("state").$type<MeetingState>().notNull(),
  speakers: text("speakers", { mode: "json" }).$type<Record<string, string>>().notNull(),
  /** The bot in charge has dealt with every line up to this one. */
  readRev: integer("read_rev").notNull().default(0),
  consentAtMs: integer("consent_at_ms").notNull(),
  createdAtMs: integer("created_at_ms").notNull(),
  endedAtMs: integer("ended_at_ms"),
}, (t) => [
  index("idx_community_meetings_owner").on(t.ownerUserId, t.createdAtMs, t.id),
  index("idx_community_meetings_bot").on(t.botUserId),
]);

export const communityMeetingLine = sqliteTable("community_meeting_lines", {
  meetingId: text("meeting_id").notNull().references(() => communityMeeting.id, { onDelete: "cascade" }),
  seq: integer("seq").notNull(),
  rev: integer("rev").notNull(),
  kind: text("kind").$type<MeetingLineKind>().notNull(),
  speaker: text("speaker"),
  botUserId: text("bot_user_id"),
  toSeq: integer("to_seq"),
  startMs: integer("start_ms"),
  endMs: integer("end_ms"),
  text: text("text").notNull(),
  /** Written twice under the same name, a line stays one line. */
  sourceId: text("source_id").notNull(),
  edited: integer("edited", { mode: "boolean" }).notNull().default(false),
  createdAtMs: integer("created_at_ms").notNull(),
}, (t) => [
  primaryKey({ columns: [t.meetingId, t.seq] }),
  uniqueIndex("idx_community_meeting_lines_rev").on(t.meetingId, t.rev),
  uniqueIndex("idx_community_meeting_lines_source").on(t.meetingId, t.sourceId),
]);

export const communityMeetingNote = sqliteTable("community_meeting_notes", {
  meetingId: text("meeting_id").notNull().references(() => communityMeeting.id, { onDelete: "cascade" }),
  key: text("key").notNull(),
  version: integer("version").notNull(),
  kind: text("kind").$type<MeetingNoteKind>().notNull(),
  text: text("text").notNull(),
  basis: text("basis", { mode: "json" }).$type<MeetingBasis[]>().notNull(),
  author: text("author", { enum: ["bot", "owner"] }).notNull(),
  confirmedAtMs: integer("confirmed_at_ms"),
  createdAtMs: integer("created_at_ms").notNull(),
}, (t) => [primaryKey({ columns: [t.meetingId, t.key, t.version] })]);
