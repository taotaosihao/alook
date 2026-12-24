import { Buffer } from "node:buffer"
import { createHash } from "node:crypto"
import { COMMUNITY_BOT_ACTOR_HEADER } from "@alook/shared"
import { contentDisposition } from "@alook/shared/content-disposition"
import { queries } from "@alook/shared/db"
import { Hono, type Context, type MiddlewareHandler } from "hono"
import { nanoid } from "nanoid"
import { z } from "zod"
import { requireCookieHumanAuth, requireDaemonAuth, requireHumanAuth } from "../middleware/auth"
import { getDb, getPrimaryDb } from "../services/db"
import { deviceFileObjectKey } from "../services/device-files"
import { isCookieHumanSameOrigin } from "../services/session-auth"
import type { AppEnv } from "../types"

const FILE_TTL_MS = 24 * 60 * 60 * 1000
const MAX_FILE_BYTES = 16 * 1024 * 1024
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

async function readFileBody(request: Request): Promise<
  | { ok: true; bytes: Uint8Array<ArrayBuffer> }
  | { ok: false; status: 400 | 413; error: string }
> {
  const lengthHeader = request.headers.get("content-length")
  const declaredLength = lengthHeader === null ? undefined : Number(lengthHeader)
  const tooLarge = { ok: false, status: 413, error: "file exceeds 16 MiB" } as const
  const invalidBody = { ok: false, status: 400, error: "invalid file body" } as const
  if (declaredLength !== undefined) {
    if (!Number.isSafeInteger(declaredLength) || declaredLength < 0) return invalidBody
    if (declaredLength > MAX_FILE_BYTES) return tooLarge
  }

  const reader = request.body?.getReader()
  if (!reader) {
    return declaredLength
      ? invalidBody
      : { ok: true, bytes: new Uint8Array(0) }
  }

  let bytes = new Uint8Array(declaredLength ?? 0)
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const nextLength = length + value.byteLength
      if (nextLength > MAX_FILE_BYTES) {
        await reader.cancel().catch(() => undefined)
        return tooLarge
      }
      if (nextLength > bytes.byteLength) {
        const grown = new Uint8Array(Math.min(MAX_FILE_BYTES, Math.max(nextLength, bytes.byteLength * 2)))
        grown.set(bytes.subarray(0, length))
        bytes = grown
      }
      bytes.set(value, length)
      length = nextLength
    }
  } catch {
    return invalidBody
  } finally {
    reader.releaseLock()
  }
  if (declaredLength !== undefined && declaredLength !== length) return invalidBody
  return { ok: true, bytes: bytes.subarray(0, length) }
}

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
        name: machine.displayName || machine.hostname || machine.id,
      }))
      return c.json({ targets: [...targets, WEB_TARGET] })
    })
    .post("/send", async (c) => {
      const db = getPrimaryDb(c.env.DB)
      const { ownerUserId } = getMailbox(c)
      const mediaType = c.req.header("content-type")?.split(";", 1)[0]?.trim().toLowerCase()
      if (mediaType !== BINARY_MEDIA_TYPE) return c.json({ error: "unsupported media type" }, 415)
      const parsed = uploadQuery.safeParse(c.req.query())
      if (!parsed.success) return c.json({ error: "invalid target, name, or SHA-256" }, 400)
      const { target, name, sha256 } = parsed.data
      if (target !== WEB_TARGET.id && !await machineQueries.getMachineByIdForUser(db, ownerUserId, target)) {
        return c.json({ error: "target not found" }, 404)
      }

      const body = await readFileBody(c.req.raw)
      if (!body.ok) return c.json({ error: body.error }, body.status)
      const digest = createHash("sha256").update(body.bytes).digest()
      if (digest.toString("hex") !== sha256) return c.json({ error: "SHA-256 mismatch" }, 400)

      const file = {
        id: `df_${nanoid()}`,
        name,
        size: body.bytes.byteLength,
        sha256,
        targetMachineId: target,
        expiresAtMs: Date.now() + FILE_TTL_MS,
      }
      const objectKey = deviceFileObjectKey(ownerUserId, file.id)
      await fileQueries.reserveDeviceFile(db, { ...file, ownerUserId })
      await c.env.COMMUNITY_MEDIA.put(objectKey, body.bytes, {
        sha256: digest,
        httpMetadata: { contentType: BINARY_MEDIA_TYPE },
      })
      const ready = await fileQueries.publishDeviceFile(db, ownerUserId, file.id, Date.now())
      if (!ready) {
        await c.env.COMMUNITY_MEDIA.delete(objectKey)
        return c.json({ error: "file expired during transfer" }, 410)
      }
      return c.json({ file }, 201)
    })
    .get("/inbox", async (c) => {
      const { ownerUserId, targetMachineId } = getMailbox(c)
      const db = getInboxDb(c.env.DB, targetMachineId)
      const files = await fileQueries.listDeviceFileInbox(db, ownerUserId, targetMachineId, Date.now())
      return c.json({ files })
    })
    .delete("/:id", async (c) => {
      const { ownerUserId, targetMachineId } = getMailbox(c)
      const db = getPrimaryDb(c.env.DB)
      const file = await fileQueries.getDeviceFile(db, ownerUserId, targetMachineId, c.req.param("id"), Date.now())
      if (!file) return c.json({ error: "file not found" }, 404)
      await c.env.COMMUNITY_MEDIA.delete(deviceFileObjectKey(ownerUserId, file.id))
      await fileQueries.deleteDeviceFile(db, ownerUserId, targetMachineId, file.id)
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
