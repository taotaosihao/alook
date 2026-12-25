import { Buffer } from "node:buffer"
import { COMMUNITY_BOT_ACTOR_HEADER, DEVICE_FILE_MAX_BYTES, DEVICE_FILE_MAX_LABEL } from "@alook/shared"
import { contentDisposition } from "@alook/shared/content-disposition"
import { queries } from "@alook/shared/db"
import { Hono, type Context, type MiddlewareHandler } from "hono"
import { nanoid } from "nanoid"
import { z } from "zod"
import { requireCookieHumanAuth, requireDaemonAuth, requireHumanAuth } from "../middleware/auth"
import { getDb, getPrimaryDb } from "../services/db"
import { deviceFileObjectKey, notifyPhoneOfDeviceFile } from "../services/device-files"
import { isCookieHumanSameOrigin } from "../services/session-auth"
import type { AppEnv } from "../types"

const FILE_TTL_MS = 24 * 60 * 60 * 1000
const BINARY_MEDIA_TYPE = "application/octet-stream"
const WEB_TARGET = { id: "web", name: "Web / Desktop" }
const fileQueries = queries.communityDeviceFile
const machineQueries = queries.communityMachine
const filenameEncoder = new TextEncoder()
const requireWebReadSession = requireHumanAuth()
const requireWebWriteSession = requireCookieHumanAuth()

type DeviceFileMailbox = { ownerUserId: string; targetMachineId: string }

const requireWebFileAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.header("Cross-Origin-Resource-Policy", "same-origin")
  const fetchSite = c.req.header("sec-fetch-site")
  if (fetchSite !== undefined && fetchSite !== "same-origin" && fetchSite !== "none") {
    return c.json({ error: "FORBIDDEN" }, 403)
  }
  if (c.req.method === "POST") return requireWebWriteSession(c, next)
  if (c.req.header("origin") !== undefined && !isCookieHumanSameOrigin(c.req.raw, c.env.ALOOK_PUBLIC_URL)) {
    return c.json({ error: "FORBIDDEN" }, 403)
  }
  if (c.req.raw.headers.has("Authorization")) return c.json({ error: "UNAUTHORIZED" }, 401)
  return requireWebReadSession(c, next)
}

function getInboxDb(d1: D1Database, targetMachineId: string) {
  return targetMachineId === WEB_TARGET.id ? getPrimaryDb(d1) : getDb(d1)
}

/** The sender disconnected, or sent fewer or more bytes than it declared. */
const isIncompleteBody = (error: unknown) => error instanceof Error && /FixedLengthStream|connection lost|disconnect/i.test(error.message)

const machineName = (machine: { id: string; displayName?: string | null; hostname?: string | null }) =>
  machine.displayName || machine.hostname || machine.id

const uploadQuery = z.object({
  target: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  name: z.string().min(1).max(255).refine((name) => {
    const trimmed = name.trim()
    return trimmed !== "" && trimmed !== "." && trimmed !== ".."
      && !/[\/\\\p{Cc}]/u.test(name)
      && filenameEncoder.encode(name).length <= 255
  }),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i).transform((value) => value.toLowerCase()),
})

/** R2's own checksum check failed: the bytes are not the ones the sender hashed. */
const isChecksumMismatch = (error: unknown) => error instanceof Error && /\(10037\)|checksum/i.test(error.message)

function createDeviceFilesRoutes(
  authenticate: MiddlewareHandler<AppEnv>,
  getMailbox: (c: Context<AppEnv>) => DeviceFileMailbox,
) {
  return new Hono<AppEnv>()
    .use("*", async (c, next) => {
      c.header("Cache-Control", "private, no-store, max-age=0")
      c.header("Vary", "Authorization")
      if (c.req.raw.headers.has(COMMUNITY_BOT_ACTOR_HEADER)) {
        return c.json({ error: "bot selection is not supported by this endpoint" }, 403)
      }
      return authenticate(c, next)
    })
    .get("/targets", async (c) => {
      const { ownerUserId } = getMailbox(c)
      const machines = await machineQueries.listMachinesForUser(getDb(c.env.DB), ownerUserId)
      const targets = machines.map((machine) => ({
        id: machine.id,
        name: machineName(machine),
      }))
      return c.json({ targets: [...targets, WEB_TARGET] })
    })
    .post("/send", async (c) => {
      const db = getPrimaryDb(c.env.DB)
      const { ownerUserId, targetMachineId: sourceMachineId } = getMailbox(c)
      const mediaType = c.req.header("content-type")?.split(";", 1)[0]?.trim().toLowerCase()
      if (mediaType !== BINARY_MEDIA_TYPE) return c.json({ error: "unsupported media type" }, 415)
      const parsed = uploadQuery.safeParse(c.req.query())
      if (!parsed.success) return c.json({ error: "invalid target, name, or SHA-256" }, 400)
      const { target, name, sha256 } = parsed.data
      const size = Number(c.req.header("content-length") ?? NaN)
      if (!Number.isSafeInteger(size) || size < 0) return c.json({ error: "Content-Length is required" }, 411)
      if (size > DEVICE_FILE_MAX_BYTES) return c.json({ error: `file exceeds ${DEVICE_FILE_MAX_LABEL}` }, 413)
      const [receiver, sender] = await Promise.all([target, sourceMachineId].map((id) =>
        id === WEB_TARGET.id ? null : machineQueries.getMachineByIdForUser(db, ownerUserId, id)))
      if (target !== WEB_TARGET.id && !receiver) return c.json({ error: "target not found" }, 404)

      const file = {
        id: `df_${nanoid()}`,
        name,
        size,
        sha256,
        targetMachineId: target,
        expiresAtMs: Date.now() + FILE_TTL_MS,
        sourceMachineId,
        downloadedAtMs: null,
      }
      const objectKey = deviceFileObjectKey(ownerUserId, file.id)
      await fileQueries.reserveDeviceFile(db, { ...file, ownerUserId })
      const { readable, writable } = new FixedLengthStream(size)
      // A failed copy also fails the put below, which is where it is handled.
      void (c.req.raw.body?.pipeTo(writable) ?? writable.close()).catch(() => undefined)
      try {
        await c.env.COMMUNITY_MEDIA.put(objectKey, readable, {
          sha256,
          httpMetadata: { contentType: BINARY_MEDIA_TYPE },
        })
      } catch (error) {
        const mismatch = isChecksumMismatch(error)
        // Otherwise the reserved row stays, so the expiry job removes anything that was stored.
        if (!mismatch && !isIncompleteBody(error)) throw error
        await fileQueries.deleteDeviceFile(db, ownerUserId, file.id)
        return c.json({ error: mismatch ? "SHA-256 mismatch" : "invalid file body" }, 400)
      }
      const ready = await fileQueries.publishDeviceFile(db, ownerUserId, file.id, Date.now())
      if (!ready) {
        await c.env.COMMUNITY_MEDIA.delete(objectKey)
        return c.json({ error: "file expired during transfer" }, 410)
      }
      if (receiver?.platform === "android") {
        await notifyPhoneOfDeviceFile(c.env, {
          machineId: receiver.id, ownerUserId, name, sourceName: sender ? machineName(sender) : WEB_TARGET.name,
        })
      }
      return c.json({ file }, 201)
    })
    .get("/inbox", async (c) => {
      const { ownerUserId, targetMachineId } = getMailbox(c)
      const db = getInboxDb(c.env.DB, targetMachineId)
      const files = await fileQueries.listDeviceFileInbox(db, ownerUserId, targetMachineId, Date.now())
      return c.json({ files })
    })
    .get("/sent", async (c) => {
      const { ownerUserId, targetMachineId } = getMailbox(c)
      const db = getInboxDb(c.env.DB, targetMachineId)
      return c.json({ files: await fileQueries.listSentDeviceFiles(db, ownerUserId, targetMachineId, Date.now()) })
    })
    .delete("/:id", async (c) => {
      const { ownerUserId, targetMachineId } = getMailbox(c)
      const db = getPrimaryDb(c.env.DB)
      const file = await fileQueries.getRemovableDeviceFile(db, ownerUserId, targetMachineId, c.req.param("id"), Date.now())
      if (!file) return c.json({ error: "file not found" }, 404)
      await c.env.COMMUNITY_MEDIA.delete(deviceFileObjectKey(ownerUserId, file.id))
      await fileQueries.deleteDeviceFile(db, ownerUserId, file.id)
      return c.json({ ok: true })
    })
    .get("/:id/download", async (c) => {
      const { ownerUserId, targetMachineId } = getMailbox(c)
      const db = getInboxDb(c.env.DB, targetMachineId)
      const file = await fileQueries.getDeviceFile(db, ownerUserId, targetMachineId, c.req.param("id"), Date.now())
      if (!file) return c.json({ error: "file not found" }, 404)
      const object = await c.env.COMMUNITY_MEDIA.get(deviceFileObjectKey(ownerUserId, file.id))
      if (!object) return c.json({ error: "file not found" }, 404)
      const checksum = object.checksums.sha256
      if (object.size !== file.size || !checksum || Buffer.from(checksum).toString("hex") !== file.sha256) {
        await object.body.cancel().catch(() => undefined)
        return c.json({ error: "stored file failed verification" }, 502)
      }
      if (file.downloadedAtMs === null) {
        await fileQueries.markDeviceFileDownloaded(getPrimaryDb(c.env.DB), ownerUserId, file.id, Date.now())
      }
      return c.body(object.body, 200, {
        "Content-Type": BINARY_MEDIA_TYPE,
        "Content-Length": String(file.size),
        "Content-Disposition": contentDisposition("attachment", file.name),
        "X-Content-SHA256": file.sha256,
        "X-Device-File-Size": String(file.size),
        "X-Content-Type-Options": "nosniff",
      })
    })
}

export const deviceFilesRoutes = createDeviceFilesRoutes(requireDaemonAuth(), (c) => {
  const { userId: ownerUserId, machineId: targetMachineId } = c.get("daemonAuth")!
  return { ownerUserId, targetMachineId }
})

export const communityDeviceFilesRoutes = createDeviceFilesRoutes(requireWebFileAuth, (c) => ({
  ownerUserId: c.get("humanAuth")!.userId,
  targetMachineId: WEB_TARGET.id,
}))
