import { and, asc, desc, eq, gt, inArray, lte } from "drizzle-orm";
import type { Database } from "../../index";
import { communityDeviceFile } from "../../community-device-file-schema";

const fileFields = {
  id: communityDeviceFile.id,
  name: communityDeviceFile.name,
  size: communityDeviceFile.size,
  sha256: communityDeviceFile.sha256,
  targetMachineId: communityDeviceFile.targetMachineId,
  expiresAtMs: communityDeviceFile.expiresAtMs,
};

export type DeviceFile = Pick<typeof communityDeviceFile.$inferSelect, keyof typeof fileFields>;

const INBOX_LIMIT = 100;
export const DEVICE_FILE_EXPIRY_BATCH_SIZE = 64;

function inboxScope(ownerUserId: string, targetMachineId: string, nowMs: number) {
  return and(
    eq(communityDeviceFile.ownerUserId, ownerUserId),
    eq(communityDeviceFile.targetMachineId, targetMachineId),
    eq(communityDeviceFile.ready, true),
    gt(communityDeviceFile.expiresAtMs, nowMs),
  );
}

export async function reserveDeviceFile(db: Database, file: DeviceFile & { ownerUserId: string }) {
  await db.insert(communityDeviceFile).values(file);
}

export async function publishDeviceFile(db: Database, ownerUserId: string, id: string, nowMs: number) {
  const rows = await db.update(communityDeviceFile)
    .set({ ready: true })
    .where(and(
      eq(communityDeviceFile.id, id),
      eq(communityDeviceFile.ownerUserId, ownerUserId),
      gt(communityDeviceFile.expiresAtMs, nowMs),
    ))
    .returning({ id: communityDeviceFile.id });
  return rows.length > 0;
}

export function listDeviceFileInbox(db: Database, ownerUserId: string, targetMachineId: string, nowMs: number) {
  return db.select(fileFields)
    .from(communityDeviceFile)
    .where(inboxScope(ownerUserId, targetMachineId, nowMs))
    .orderBy(desc(communityDeviceFile.expiresAtMs), desc(communityDeviceFile.id))
    .limit(INBOX_LIMIT);
}

export async function getDeviceFile(db: Database, ownerUserId: string, targetMachineId: string, id: string, nowMs: number) {
  const [file] = await db.select(fileFields)
    .from(communityDeviceFile)
    .where(and(eq(communityDeviceFile.id, id), inboxScope(ownerUserId, targetMachineId, nowMs)))
    .limit(1);
  return file ?? null;
}

export async function deleteDeviceFile(db: Database, ownerUserId: string, targetMachineId: string, id: string) {
  await db.delete(communityDeviceFile).where(and(
    eq(communityDeviceFile.id, id),
    eq(communityDeviceFile.ownerUserId, ownerUserId),
    eq(communityDeviceFile.targetMachineId, targetMachineId),
  ));
}

export function listExpiredDeviceFiles(db: Database, nowMs: number) {
  return db.select({ id: communityDeviceFile.id, ownerUserId: communityDeviceFile.ownerUserId })
    .from(communityDeviceFile)
    .where(lte(communityDeviceFile.expiresAtMs, nowMs))
    .orderBy(asc(communityDeviceFile.expiresAtMs), asc(communityDeviceFile.id))
    .limit(DEVICE_FILE_EXPIRY_BATCH_SIZE);
}

export async function deleteExpiredDeviceFiles(db: Database, ids: string[], nowMs: number) {
  await db.delete(communityDeviceFile).where(and(
    inArray(communityDeviceFile.id, ids),
    lte(communityDeviceFile.expiresAtMs, nowMs),
  ));
}
