import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { user } from "./schema";
import { communityChannel } from "./community-schema";

export const communityNote = sqliteTable("community_notes", {
  id: text("id").primaryKey(),
  ownerUserId: text("owner_user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  botUserId: text("bot_user_id").references(() => user.id, { onDelete: "set null" }),
  channelId: text("channel_id").references(() => communityChannel.id, { onDelete: "set null" }),
  messageSeq: integer("message_seq"),
  kind: text("kind", { enum: ["note", "bookmark"] }).notNull().default("note"),
  state: text("state", { enum: ["organizing", "ready"] }).notNull(),
  title: text("title").notNull().default(""),
  content: text("content").notNull().default(""),
  tags: text("tags", { mode: "json" }).$type<string[]>().notNull(),
  sourceTitle: text("source_title"),
  sourceUrl: text("source_url"),
  original: text("original").notNull().default(""),
  archivedAtMs: integer("archived_at_ms"),
  createdAtMs: integer("created_at_ms").notNull(),
  updatedAtMs: integer("updated_at_ms").notNull(),
}, (t) => [
  index("idx_community_notes_owner").on(t.ownerUserId, t.createdAtMs, t.id),
  index("idx_community_notes_bot").on(t.botUserId),
  index("idx_community_notes_channel").on(t.channelId),
]);
