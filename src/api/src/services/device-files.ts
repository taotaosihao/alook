import { queries, type Database } from "@alook/shared/db"

export const DEVICE_FILE_EXPIRY_CRON = "*/15 * * * *"
const EXPIRY_BATCHES_PER_RUN = 8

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
