import { afterEach, beforeEach, expect, it } from "vitest";
import { createMigratedDb } from "../helpers/migrated-db";
import * as files from "../../src/db/queries/community/device-file";

let fixture: ReturnType<typeof createMigratedDb>;
let last: { query: string; params: unknown[] };
beforeEach(() => {
  fixture = createMigratedDb({ logQuery: (query, params) => { last = { query, params }; } });
});
afterEach(() => fixture.sqlite.close());

const item = { id: "first", name: "report", size: 8, sha256: "a".repeat(64), targetMachineId: "phone", expiresAtMs: 100, sourceMachineId: "web", downloadedAtMs: null };
function plan() {
  const rows = fixture.sqlite.prepare("EXPLAIN QUERY PLAN " + last.query).all(...last.params) as Array<{ detail: string }>;
  expect(rows.some(row => row.detail.startsWith("SCAN "))).toBe(false);
  return rows.map(row => row.detail).join(" ");
}

it("exposes only published bytes to their recipient until the expiry boundary", async () => {
  const { db } = fixture;
  await files.reserveDeviceFile(db, { ...item, ownerUserId: "a" });
  expect(await files.publishDeviceFile(db, "b", item.id, 1)).toBe(false);
  expect(await files.getDeviceFile(db, "a", "phone", item.id, 1)).toBeNull();
  expect(await files.publishDeviceFile(db, "a", item.id, 1)).toBe(true);
  expect(await files.getDeviceFile(db, "a", "other", item.id, 1)).toBeNull();
  expect(await files.getDeviceFile(db, "b", "phone", item.id, 1)).toBeNull();
  expect(await files.getDeviceFile(db, "a", "phone", item.id, 99)).toEqual(item);
  expect(await files.getDeviceFile(db, "a", "phone", item.id, 100)).toBeNull();
  expect(await files.publishDeviceFile(db, "a", item.id, 100)).toBe(false);
});

it("uses scoped inbox and bounded expiry indexes even with unrelated and unfinished transfers", async () => {
  const { db, sqlite } = fixture;
  await files.reserveDeviceFile(db, { ...item, ownerUserId: "a" });
  await files.publishDeviceFile(db, "a", item.id, 1);
  for (const count of [0, 10000]) {
    sqlite.exec(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<${count})
      INSERT INTO community_device_file SELECT 'other-'||i,'b','phone','n',1,'a',200,1,'web',NULL FROM seq WHERE i<=${count}`);
    expect(await files.listDeviceFileInbox(db, "a", "phone", 1)).toEqual([item]);
    expect(plan()).toContain("owner_user_id=? AND target_machine_id=? AND ready=? AND expires_at_ms>?");
  }
  for (let i = 0; i < files.DEVICE_FILE_EXPIRY_BATCH_SIZE + 1; i++) {
    await files.reserveDeviceFile(db, { ...item, id: "staged-" + i, ownerUserId: "a", expiresAtMs: 50 });
  }
  const batch = await files.listExpiredDeviceFiles(db, 50);
  expect(plan()).toContain("idx_community_device_file_expiry");
  expect(batch).toHaveLength(files.DEVICE_FILE_EXPIRY_BATCH_SIZE);
  await files.deleteExpiredDeviceFiles(db, [...batch.map(row => row.id), item.id], 50);
  expect(await files.listExpiredDeviceFiles(db, 50)).toHaveLength(1);
  expect(await files.listDeviceFileInbox(db, "a", "phone", 50)).toEqual([item]);
});

it("lets the receiver or the sender remove a file, and nobody else", async () => {
  const { db } = fixture;
  await files.reserveDeviceFile(db, { ...item, ownerUserId: "a" });
  await files.publishDeviceFile(db, "a", item.id, 1);
  expect(await files.getRemovableDeviceFile(db, "a", "phone", item.id, 1)).toEqual({ id: item.id });
  expect(await files.getRemovableDeviceFile(db, "a", "web", item.id, 1)).toEqual({ id: item.id });
  expect(await files.getRemovableDeviceFile(db, "a", "other", item.id, 1)).toBeNull();
  expect(await files.getRemovableDeviceFile(db, "b", "phone", item.id, 1)).toBeNull();
  expect(await files.getRemovableDeviceFile(db, "a", "phone", item.id, 100)).toBeNull();
  await files.deleteDeviceFile(db, "b", item.id);
  expect(await files.listDeviceFileInbox(db, "a", "phone", 1)).toEqual([item]);
  await files.deleteDeviceFile(db, "a", item.id);
  expect(await files.listDeviceFileInbox(db, "a", "phone", 1)).toEqual([]);
});

it("shows the sender what was sent and when it was first downloaded", async () => {
  const { db } = fixture;
  await files.reserveDeviceFile(db, { ...item, ownerUserId: "a" });
  expect(await files.listSentDeviceFiles(db, "a", "web", 1)).toEqual([]);
  await files.publishDeviceFile(db, "a", item.id, 1);
  expect(await files.listSentDeviceFiles(db, "a", "web", 1)).toEqual([item]);
  expect(plan()).toContain("idx_community_device_file_sent");
  expect(await files.listSentDeviceFiles(db, "a", "phone", 1)).toEqual([]);
  expect(await files.listSentDeviceFiles(db, "b", "web", 1)).toEqual([]);
  expect(await files.markDeviceFileDownloaded(db, "b", item.id, 5)).toBe(false);
  expect(await files.markDeviceFileDownloaded(db, "a", item.id, 5)).toBe(true);
  expect(await files.markDeviceFileDownloaded(db, "a", item.id, 9)).toBe(false);
  expect(await files.listSentDeviceFiles(db, "a", "web", 1)).toEqual([{ ...item, downloadedAtMs: 5 }]);
});
