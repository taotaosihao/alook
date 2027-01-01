import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { user } from "./schema";

/** The bot that gets what is meant for none in particular, and that keeps what all of them know about their owner. */
export const communityDefaultBot = sqliteTable("community_default_bots", {
  ownerUserId: text("owner_user_id").primaryKey().references(() => user.id, { onDelete: "cascade" }),
  botUserId: text("bot_user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  updatedAtMs: integer("updated_at_ms").notNull(),
}, (t) => [index("idx_community_default_bots_bot").on(t.botUserId)]);
