import {
  CloudEnvUpsertRequestSchema,
  DEFAULT_INSTABOX_API_BASE_URL,
  normalizeInstaboxBaseUrl,
  suspendInstaboxSandbox,
  wakeOrStartInstaboxSandbox,
  WS_EVENTS,
} from "@alook/shared"
import { queries } from "@alook/shared/db"
import { Hono } from "hono"
import { requireHumanAuth } from "../../middleware/auth"
import { getPrimaryDb } from "../../services/db"
import { broadcastToUserSafe } from "../../services/fanout"
import type { AppEnv } from "../../types"
import { makeFanoutDeps } from "../route-helpers"

function mapInstaboxFailureStatus(status: number, code: string): 404 | 409 | 502 | 503 {
  if (status === 404) return 404
  if (status === 409 || code === "machine_cooldown" || code === "operation_conflict") return 409
  if (status === 503 || code === "no_capacity" || code === "host_unavailable") return 503
  return 502
}

export const machineCloudEnvRoutes = new Hono<AppEnv>()
  .put("/:id/cloud-env", requireHumanAuth(), async (c) => {
    const human = c.get("humanAuth")!
    const machineId = c.req.param("id")?.trim() ?? ""
    if (!machineId) return c.json({ error: "machine id is required" }, 400)
    const parsed = CloudEnvUpsertRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json({ error: "Invalid cloud environment configuration." }, 400)
    }
    let apiBaseUrl: string
    try {
      apiBaseUrl = normalizeInstaboxBaseUrl(parsed.data.apiBaseUrl ?? DEFAULT_INSTABOX_API_BASE_URL)
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "Invalid API base URL" }, 400)
    }
    const db = getPrimaryDb(c.env.DB)
    const machine = await queries.communityMachine.getMachineByIdForUser(db, human.userId, machineId)
    if (!machine) return c.json({ error: "machine not found" }, 404)

    const cloudEnv = await queries.communityMachineCloudEnv.upsertCloudEnvForOwner(db, {
      machineId: machine.id,
      ownerUserId: human.userId,
      provider: parsed.data.provider,
      externalId: parsed.data.externalId,
      externalName: parsed.data.externalName || parsed.data.externalId,
      apiBaseUrl,
      onDemandWake: parsed.data.onDemandWake,
    })

    await broadcastToUserSafe(makeFanoutDeps(c, db), human.userId, {
      type: WS_EVENTS.MACHINE_UPDATED,
      machine: queries.communityMachine.toSummary(machine),
    })
    return c.json({ cloudEnv }, 200)
  })
  .delete("/:id/cloud-env", requireHumanAuth(), async (c) => {
    const human = c.get("humanAuth")!
    const machineId = c.req.param("id")?.trim() ?? ""
    if (!machineId) return c.json({ error: "machine id is required" }, 400)
    const db = getPrimaryDb(c.env.DB)
    const machine = await queries.communityMachine.getMachineByIdForUser(db, human.userId, machineId)
    if (!machine) return c.json({ error: "machine not found" }, 404)

    const removed = await queries.communityMachineCloudEnv.deleteCloudEnvForOwner(db, human.userId, machine.id)
    if (removed) {
      await broadcastToUserSafe(makeFanoutDeps(c, db), human.userId, {
        type: WS_EVENTS.MACHINE_UPDATED,
        machine: queries.communityMachine.toSummary(machine),
      })
    }
    return c.json({ removed }, 200)
  })
  .post("/:id/cloud-env/wake", requireHumanAuth(), async (c) => {
    const human = c.get("humanAuth")!
    const machineId = c.req.param("id")?.trim() ?? ""
    if (!machineId) return c.json({ error: "machine id is required" }, 400)
    const db = getPrimaryDb(c.env.DB)
    const envRow = await queries.communityMachineCloudEnv.getCloudEnvForOwner(db, human.userId, machineId)
    if (!envRow) {
      return c.json({ error: "No cloud environment is linked to this machine.", code: "CLOUD_ENV_NOT_FOUND" }, 404)
    }
    const apiKey = c.env.INSTABOX_API_KEY?.trim()
    if (!apiKey) {
      return c.json({ error: "Instabox API key is not configured on this server.", code: "CLOUD_ENV_UNCONFIGURED" }, 503)
    }
    const result = await wakeOrStartInstaboxSandbox({
      apiKey,
      sandboxId: envRow.externalId,
      apiBaseUrl: c.env.INSTABOX_API_URL?.trim() || envRow.apiBaseUrl,
    })
    if (!result.ok) {
      return c.json(
        {
          error: result.message,
          code: result.code,
          ...(result.retryAfterSeconds !== undefined ? { retryAfterSeconds: result.retryAfterSeconds } : {}),
        },
        mapInstaboxFailureStatus(result.status, result.code),
      )
    }
    await queries.communityMachineCloudEnv.markManualCloudEnvWake(db, human.userId, machineId)
    return c.json(result, 200)
  })
  .post("/:id/cloud-env/suspend", requireHumanAuth(), async (c) => {
    const human = c.get("humanAuth")!
    const machineId = c.req.param("id")?.trim() ?? ""
    if (!machineId) return c.json({ error: "machine id is required" }, 400)
    const db = getPrimaryDb(c.env.DB)
    const envRow = await queries.communityMachineCloudEnv.getCloudEnvForOwner(db, human.userId, machineId)
    if (!envRow) {
      return c.json({ error: "No cloud environment is linked to this machine.", code: "CLOUD_ENV_NOT_FOUND" }, 404)
    }
    const apiKey = c.env.INSTABOX_API_KEY?.trim()
    if (!apiKey) {
      return c.json({ error: "Instabox API key is not configured on this server.", code: "CLOUD_ENV_UNCONFIGURED" }, 503)
    }
    const result = await suspendInstaboxSandbox({
      apiKey,
      sandboxId: envRow.externalId,
      apiBaseUrl: c.env.INSTABOX_API_URL?.trim() || envRow.apiBaseUrl,
    })
    if (!result.ok) {
      return c.json(
        {
          error: result.message,
          code: result.code,
          ...(result.retryAfterSeconds !== undefined ? { retryAfterSeconds: result.retryAfterSeconds } : {}),
        },
        mapInstaboxFailureStatus(result.status, result.code),
      )
    }
    return c.json(result, 200)
  })
