import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { user } from "./schema";
import { communityChannel } from "./community-schema";

export const communityTodo = sqliteTable("community_todos", {
  id: text("id").primaryKey(),
  ownerUserId: text("owner_user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  botUserId: text("bot_user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  channelId: text("channel_id").notNull().references(() => communityChannel.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  dueAtMs: integer("due_at_ms"),
  doneAtMs: integer("done_at_ms"),
  alarmSentAtMs: integer("alarm_sent_at_ms"),
  createdAtMs: integer("created_at_ms").notNull(),
  updatedAtMs: integer("updated_at_ms").notNull(),
}, (t) => [
  index("idx_community_todos_bot").on(t.botUserId),
  index("idx_community_todos_channel").on(t.channelId),
  index("idx_community_todos_open").on(t.ownerUserId, t.doneAtMs, t.createdAtMs, t.id),
  index("idx_community_todos_due").on(t.ownerUserId, t.doneAtMs, t.dueAtMs),
]);
