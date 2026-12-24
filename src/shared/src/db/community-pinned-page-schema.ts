import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { user } from "./schema";

export const communityPinnedPage = sqliteTable("community_pinned_page", {
  id: text("id").primaryKey(),
  ownerUserId: text("owner_user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  url: text("url").notNull(),
  createdAtMs: integer("created_at_ms").notNull(),
}, (t) => [
  uniqueIndex("idx_community_pinned_page_owner_url").on(t.ownerUserId, t.url),
  index("idx_community_pinned_page_owner_created").on(t.ownerUserId, t.createdAtMs, t.id),
]);
