import { and, eq, isNull, lte, or } from "drizzle-orm";
import type { Database } from "../../index";
import { communityMachineCloudEnv } from "../../community-machine-schema";
import type { CommunityMachineCloudEnv } from "../../../schemas";

const DEFAULT_CLOUD_ENV_WAKE_DEBOUNCE_MS = 20_000;

type MachineCloudEnvRow = typeof communityMachineCloudEnv.$inferSelect;

export function toCloudEnvSummary(row: MachineCloudEnvRow): CommunityMachineCloudEnv {
  return {
    provider: row.provider as "instabox",
    externalId: row.externalId,
    externalName: row.externalName,
    apiBaseUrl: row.apiBaseUrl,
    onDemandWake: row.onDemandWake,
    lastWakeRequestedAtMs: row.lastWakeRequestedAtMs ?? null,
  };
}

export async function getCloudEnvForOwner(
  db: Database,
  ownerUserId: string,
  machineId: string,
): Promise<MachineCloudEnvRow | null> {
  const rows = await db
    .select()
    .from(communityMachineCloudEnv)
    .where(
      and(
        eq(communityMachineCloudEnv.ownerUserId, ownerUserId),
        eq(communityMachineCloudEnv.machineId, machineId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function upsertCloudEnvForOwner(
  db: Database,
  input: {
    machineId: string;
    ownerUserId: string;
    provider: "instabox";
    externalId: string;
    externalName: string;
    apiBaseUrl: string;
    onDemandWake: boolean;
  },
): Promise<CommunityMachineCloudEnv> {
  const now = new Date().toISOString();
  const [row] = await db
    .insert(communityMachineCloudEnv)
    .values({
      machineId: input.machineId,
      ownerUserId: input.ownerUserId,
      provider: input.provider,
      externalId: input.externalId,
      externalName: input.externalName,
      apiBaseUrl: input.apiBaseUrl,
      onDemandWake: input.onDemandWake,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: communityMachineCloudEnv.machineId,
      set: {
        provider: input.provider,
        externalId: input.externalId,
        externalName: input.externalName,
        apiBaseUrl: input.apiBaseUrl,
        onDemandWake: input.onDemandWake,
        updatedAt: now,
      },
      setWhere: eq(communityMachineCloudEnv.ownerUserId, input.ownerUserId),
    })
    .returning();
  if (!row) {
    throw new Error("cloud_env_upsert_failed");
  }
  return toCloudEnvSummary(row);
}

export async function deleteCloudEnvForOwner(
  db: Database,
  ownerUserId: string,
  machineId: string,
): Promise<boolean> {
  const deleted = await db
    .delete(communityMachineCloudEnv)
    .where(
      and(
        eq(communityMachineCloudEnv.ownerUserId, ownerUserId),
        eq(communityMachineCloudEnv.machineId, machineId),
      ),
    )
    .returning({ machineId: communityMachineCloudEnv.machineId });
  return deleted.length > 0;
}

export async function tryClaimCloudEnvWake(
  db: Database,
  machineId: string,
  nowMs = Date.now(),
  debounceMs = DEFAULT_CLOUD_ENV_WAKE_DEBOUNCE_MS,
): Promise<MachineCloudEnvRow | null> {
  const cutoffMs = nowMs - debounceMs;
  const rows = await db
    .update(communityMachineCloudEnv)
    .set({
      lastWakeRequestedAtMs: nowMs,
      updatedAt: new Date(nowMs).toISOString(),
    })
    .where(
      and(
        eq(communityMachineCloudEnv.machineId, machineId),
        eq(communityMachineCloudEnv.onDemandWake, true),
        or(
          isNull(communityMachineCloudEnv.lastWakeRequestedAtMs),
          lte(communityMachineCloudEnv.lastWakeRequestedAtMs, cutoffMs),
        ),
      ),
    )
    .returning();
  return rows[0] ?? null;
}

export async function markManualCloudEnvWake(
  db: Database,
  ownerUserId: string,
  machineId: string,
  nowMs = Date.now(),
): Promise<void> {
  await db
    .update(communityMachineCloudEnv)
    .set({
      lastWakeRequestedAtMs: nowMs,
      updatedAt: new Date(nowMs).toISOString(),
    })
    .where(
      and(
        eq(communityMachineCloudEnv.ownerUserId, ownerUserId),
        eq(communityMachineCloudEnv.machineId, machineId),
      ),
    );
}
