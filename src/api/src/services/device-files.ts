import { createLogger, type DeviceFileReceivedFrame } from "@alook/shared"
import { queries, type Database } from "@alook/shared/db"
import { postMachinePath } from "./bot-push"
import type { ApiWsDoEnv } from "./ws-do-client"

export const DEVICE_FILE_EXPIRY_CRON = "*/15 * * * *"
const EXPIRY_BATCHES_PER_RUN = 8

const log = createLogger({ service: "api-device-files" })

const fileQueries = queries.communityDeviceFile

export function deviceFileObjectKey(ownerUserId: string, id: string): string {
  return `device-files/${ownerUserId}/${id}`
}

export async function purgeExpiredDeviceFiles(db: Database, bucket: Pick<R2Bucket, "delete">) {
  const nowMs = Date.now()
  for (let batch = 0; batch < EXPIRY_BATCHES_PER_RUN; batch += 1) {
    const expired = await fileQueries.listExpiredDeviceFiles(db, nowMs)
    if (expired.length === 0) return
    await bucket.delete(expired.map(({ ownerUserId, id }) => deviceFileObjectKey(ownerUserId, id)))
    await fileQueries.deleteExpiredDeviceFiles(db, expired.map(({ id }) => id), nowMs)
    if (expired.length < fileQueries.DEVICE_FILE_EXPIRY_BATCH_SIZE) return
  }
}

/** Asks the receiving phone to show a notification. Best effort: the file is in its inbox either way. */
export async function notifyPhoneOfDeviceFile(env: ApiWsDoEnv, frame: Omit<DeviceFileReceivedFrame, "type">): Promise<void> {
  const type: DeviceFileReceivedFrame["type"] = "machine:device_file"
  try {
    const response = await postMachinePath(env, frame.machineId, "push", type, { type, ...frame })
    await response.body?.cancel()
  } catch (error) {
    log.warn("device_file_push_failed", { machineId: frame.machineId, err: String(error) })
  }
}
