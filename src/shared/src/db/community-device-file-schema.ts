import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const communityDeviceFile = sqliteTable("community_device_file", {
  id: text("id").primaryKey(),
  ownerUserId: text("owner_user_id").notNull(),
  targetMachineId: text("target_machine_id").notNull(),
  name: text("name").notNull(),
  size: integer("size").notNull(),
  sha256: text("sha256").notNull(),
  expiresAtMs: integer("expires_at_ms").notNull(),
  ready: integer("ready", { mode: "boolean" }).notNull().default(false),
}, (t) => [
  index("idx_community_device_file_inbox").on(t.ownerUserId, t.targetMachineId, t.ready, t.expiresAtMs, t.id),
  index("idx_community_device_file_expiry").on(t.expiresAtMs, t.id),
]);
