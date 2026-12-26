import { wakeOrStartInstaboxSandbox, type Logger } from "@alook/shared"
import { createDb, queries } from "@alook/shared/db"

export async function autoWakeCloudEnvForMachine(
  env: Pick<Env, "DB" | "INSTABOX_API_KEY" | "INSTABOX_API_URL">,
  machineId: string,
  log: Logger,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const apiKey = env.INSTABOX_API_KEY?.trim()
  if (!apiKey) return false
  if (!queries.communityMachineCloudEnv?.tryClaimCloudEnvWake) return false
  try {
    const claimed = await queries.communityMachineCloudEnv.tryClaimCloudEnvWake(
      createDb(env.DB),
      machineId,
    )
    if (!claimed || claimed.provider !== "instabox") return false
    const result = await wakeOrStartInstaboxSandbox(
      {
        apiKey,
        sandboxId: claimed.externalId,
        apiBaseUrl: env.INSTABOX_API_URL?.trim() || claimed.apiBaseUrl,
      },
      fetchImpl,
    )
    if (!result.ok) {
      log.warn("cloud_env_auto_wake_failed", {
        machineId,
        sandboxId: claimed.externalId,
        code: result.code,
        status: result.status,
      })
      return false
    }
    log.info("cloud_env_auto_wake_triggered", {
      machineId,
      sandboxId: claimed.externalId,
      action: result.action,
      state: result.state,
    })
    return true
  } catch (err) {
    log.warn("cloud_env_auto_wake_error", {
      machineId,
      error: err instanceof Error ? err.name : String(err),
    })
    return false
  }
}

export function scheduleAutoWakeCloudEnv(
  env: Pick<Env, "DB" | "INSTABOX_API_KEY" | "INSTABOX_API_URL">,
  machineId: string,
  log: Logger,
  waitUntil?: (promise: Promise<unknown>) => void,
): void {
  if (!env.INSTABOX_API_KEY?.trim()) return
  const task = autoWakeCloudEnvForMachine(env, machineId, log)
  if (waitUntil) waitUntil(task)
  else void task
}
