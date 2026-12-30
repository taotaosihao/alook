import { Buffer } from "node:buffer"
import {
  MachineTunnelResFrameSchema,
  TERMINAL_FILE_CHUNK_MAX_BYTES,
  TerminalFilesRequestSchema,
  TerminalInputRequestSchema,
  TerminalPreviewRequestSchema,
  type TerminalFilesResponse,
} from "@alook/shared"
import { contentDisposition } from "@alook/shared/content-disposition"
import { queries } from "@alook/shared/db"
import { Hono } from "hono"
import { requireHumanAuth } from "../../middleware/auth"
import { getDb } from "../../services/db"
import { requireMessageSurfaceAccess } from "../../services/permissions"
import { isForeignPageRequest } from "../../services/session-auth"
import { wsDoFetch } from "../../services/ws-do-client"
import type { AppEnv } from "../../types"

type ParsedRange =
  | { readonly kind: "ok"; readonly start: number; readonly end: number }
  | { readonly kind: "unsatisfiable" }
  | { readonly kind: "ignore" }

function parseSingleByteRange(header: string, size: number): ParsedRange {
  const trimmed = header.trim()
  if (!trimmed.toLowerCase().startsWith("bytes=")) return { kind: "ignore" }
  const spec = trimmed.slice(6).trim()
  if (!spec || spec.includes(",")) return { kind: "ignore" }
  if (size <= 0) return { kind: "unsatisfiable" }
  const dash = spec.indexOf("-")
  if (dash < 0) return { kind: "ignore" }
  const rawStart = spec.slice(0, dash).trim()
  const rawEnd = spec.slice(dash + 1).trim()
  if (rawStart === "" && rawEnd === "") return { kind: "ignore" }
  if (rawStart === "") {
    if (!/^\d+$/.test(rawEnd)) return { kind: "ignore" }
    const suffix = Number(rawEnd)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: "unsatisfiable" }
    const start = Math.max(0, size - suffix)
    return { kind: "ok", start, end: size - 1 }
  }
  if (!/^\d+$/.test(rawStart)) return { kind: "ignore" }
  const start = Number(rawStart)
  if (!Number.isSafeInteger(start) || start >= size) return { kind: "unsatisfiable" }
  if (rawEnd === "") {
    return { kind: "ok", start, end: size - 1 }
  }
  if (!/^\d+$/.test(rawEnd)) return { kind: "ignore" }
  const end = Math.min(size - 1, Number(rawEnd))
  if (!Number.isSafeInteger(end) || end < start) return { kind: "unsatisfiable" }
  return { kind: "ok", start, end }
}

function matchesIfRange(ifRange: string | undefined, quotedEtag: string, lastModified: string): boolean {
  if (!ifRange) return true
  const trimmed = ifRange.trim()
  if (!trimmed) return true
  if (trimmed.startsWith("W/")) return false
  if (trimmed.startsWith('"')) return trimmed === quotedEtag
  return trimmed === lastModified
}

async function fetchTerminalFileOp(
  env: AppEnv["Bindings"],
  params: {
    machineId: string
    ownerUserId: string
    botUserId: string
    channel: string
    action: "list" | "read" | "stat" | "read_chunk"
    path?: string
    offset?: number
    length?: number
  },
): Promise<{ status: number; data?: TerminalFilesResponse }> {
  const requestId = crypto.randomUUID()
  const result = await wsDoFetch(env, `/community-machine/by-id/${encodeURIComponent(params.machineId)}/tunnel`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "machine:terminal_files",
      requestId,
      machineId: params.machineId,
      ownerUserId: params.ownerUserId,
      botUserId: params.botUserId,
      channel: params.channel,
      action: params.action,
      ...(params.path !== undefined ? { path: params.path } : {}),
      ...(params.offset !== undefined ? { offset: params.offset } : {}),
      ...(params.length !== undefined ? { length: params.length } : {}),
    }),
  }, { label: "terminal-files", type: "rpc" })
  if (result.status === 409) return { status: 409 }
  const reply = MachineTunnelResFrameSchema.safeParse(await result.json().catch(() => null))
  if (!result.ok || !reply.success || reply.data.requestId !== requestId || !reply.data.terminalFiles) {
    return { status: 502 }
  }
  return { status: 200, data: reply.data.terminalFiles }
}

export const botsTerminalRoutes = new Hono<AppEnv>()
  .post("/:id/terminal-preview", requireHumanAuth(), async (c) => {
    c.header("Cache-Control", "private, no-store")
    if (isForeignPageRequest(c.req.raw, c.env.ALOOK_PUBLIC_URL)) return c.json({ error: "Invalid request origin." }, 403)
    const input = TerminalPreviewRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({ error: "Invalid terminal request." }, 400)
    const ownerUserId = c.get("humanAuth")!.userId
    if (input.data.ownerUserId !== ownerUserId) return c.json({ error: "Account changed." }, 403)

    const db = getDb(c.env.DB)
    const { channelId } = input.data
    const [bot, access] = await Promise.all([
      queries.communityBot.getBotOwnedBy(db, c.req.param("id") ?? "", ownerUserId),
      requireMessageSurfaceAccess(db, channelId, ownerUserId),
    ])
    if (!bot?.machineId) return c.json({ error: "bot not found" }, 404)
    if (!access.ok) return c.json({ error: "conversation not found" }, 404)
    const [machine, channel] = await Promise.all([
      queries.communityMachine.getMachineByIdForUser(db, ownerUserId, bot.machineId),
      // The bot is woken with this reference, and its session is named after it.
      queries.communityAgentInbox.resolveUnreadNoticeChannel(db, { channelId }, bot.id),
    ])
    if (!channel) return c.json({ error: "conversation not found" }, 404)
    if (machine?.status !== "online") return c.json({ error: "This machine is offline." }, 503)

    const requestId = crypto.randomUUID()
    const result = await wsDoFetch(c.env, `/community-machine/by-id/${encodeURIComponent(machine.id)}/tunnel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "machine:terminal_preview", requestId, machineId: machine.id, ownerUserId, botUserId: bot.id, channel }),
    }, { label: "terminal-preview", type: "rpc" })
    if (result.status === 409) return c.json({ error: "Update Alook on this machine to show the terminal.", code: "UPGRADE_REQUIRED" }, 409)
    const reply = MachineTunnelResFrameSchema.safeParse(await result.json().catch(() => null))
    if (!result.ok || !reply.success || reply.data.requestId !== requestId || !reply.data.terminalPreview) {
      return c.json({ error: "Could not read the terminal. Try again." }, 502)
    }
    return c.json(reply.data.terminalPreview)
  })
  .post("/:id/terminal-input", requireHumanAuth(), async (c) => {
    c.header("Cache-Control", "private, no-store")
    if (isForeignPageRequest(c.req.raw, c.env.ALOOK_PUBLIC_URL)) return c.json({ error: "Invalid request origin." }, 403)
    const input = TerminalInputRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({ error: "Invalid terminal input." }, 400)
    const ownerUserId = c.get("humanAuth")!.userId
    if (input.data.ownerUserId !== ownerUserId) return c.json({ error: "Account changed." }, 403)

    const db = getDb(c.env.DB)
    const { channelId, text, key, submit } = input.data
    const [bot, access] = await Promise.all([
      queries.communityBot.getBotOwnedBy(db, c.req.param("id") ?? "", ownerUserId),
      requireMessageSurfaceAccess(db, channelId, ownerUserId),
    ])
    if (!bot?.machineId) return c.json({ error: "bot not found" }, 404)
    if (!access.ok) return c.json({ error: "conversation not found" }, 404)
    const [machine, channel] = await Promise.all([
      queries.communityMachine.getMachineByIdForUser(db, ownerUserId, bot.machineId),
      queries.communityAgentInbox.resolveUnreadNoticeChannel(db, { channelId }, bot.id),
    ])
    if (!channel) return c.json({ error: "conversation not found" }, 404)
    if (machine?.status !== "online") return c.json({ error: "This machine is offline." }, 503)

    const requestId = crypto.randomUUID()
    const result = await wsDoFetch(c.env, `/community-machine/by-id/${encodeURIComponent(machine.id)}/tunnel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "machine:terminal_input",
        requestId,
        machineId: machine.id,
        ownerUserId,
        botUserId: bot.id,
        channel,
        ...(text !== undefined ? { text } : {}),
        ...(key !== undefined ? { key } : {}),
        ...(submit !== undefined ? { submit } : {}),
      }),
    }, { label: "terminal-input", type: "rpc" })
    if (result.status === 409) return c.json({ error: "Update Alook on this machine to control the terminal.", code: "UPGRADE_REQUIRED" }, 409)
    const reply = MachineTunnelResFrameSchema.safeParse(await result.json().catch(() => null))
    if (!result.ok || !reply.success || reply.data.requestId !== requestId || !reply.data.terminalInput) {
      return c.json({ error: "Could not send input to the terminal. Try again." }, 502)
    }
    return c.json(reply.data.terminalInput)
  })
  .post("/:id/terminal-files", requireHumanAuth(), async (c) => {
    c.header("Cache-Control", "private, no-store")
    if (isForeignPageRequest(c.req.raw, c.env.ALOOK_PUBLIC_URL)) return c.json({ error: "Invalid request origin." }, 403)
    const input = TerminalFilesRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({ error: "Invalid file request." }, 400)
    const ownerUserId = c.get("humanAuth")!.userId
    if (input.data.ownerUserId !== ownerUserId) return c.json({ error: "Account changed." }, 403)

    const db = getDb(c.env.DB)
    const { channelId, action, path, offset, length } = input.data
    const [bot, access] = await Promise.all([
      queries.communityBot.getBotOwnedBy(db, c.req.param("id") ?? "", ownerUserId),
      requireMessageSurfaceAccess(db, channelId, ownerUserId),
    ])
    if (!bot?.machineId) return c.json({ error: "bot not found" }, 404)
    if (!access.ok) return c.json({ error: "conversation not found" }, 404)
    const [machine, channel] = await Promise.all([
      queries.communityMachine.getMachineByIdForUser(db, ownerUserId, bot.machineId),
      queries.communityAgentInbox.resolveUnreadNoticeChannel(db, { channelId }, bot.id),
    ])
    if (!channel) return c.json({ error: "conversation not found" }, 404)
    if (machine?.status !== "online") return c.json({ error: "This machine is offline." }, 503)

    const op = await fetchTerminalFileOp(c.env, {
      machineId: machine.id,
      ownerUserId,
      botUserId: bot.id,
      channel,
      action,
      path,
      offset,
      length,
    })
    if (op.status === 409) return c.json({ error: "Update Alook on this machine to browse remote files.", code: "UPGRADE_REQUIRED" }, 409)
    if (!op.data) return c.json({ error: "Could not read remote files. Try again." }, 502)
    return c.json(op.data)
  })
  .get("/:id/terminal-files/download", requireHumanAuth(), async (c) => {
    c.header("Cache-Control", "private, no-store, max-age=0")
    c.header("Cross-Origin-Resource-Policy", "same-origin")
    const fetchSite = c.req.header("sec-fetch-site")
    if (fetchSite !== undefined && fetchSite !== "same-origin" && fetchSite !== "none") {
      return c.json({ error: "Invalid request origin." }, 403)
    }
    const channelId = c.req.query("channelId")?.trim() ?? ""
    const requestedPath = c.req.query("path")?.trim() ?? ""
    if (!channelId || channelId.length > 128 || !requestedPath || requestedPath.length > 1024) {
      return c.json({ error: "Invalid file download request." }, 400)
    }
    const ownerUserId = c.get("humanAuth")!.userId
    const db = getDb(c.env.DB)
    const [bot, access] = await Promise.all([
      queries.communityBot.getBotOwnedBy(db, c.req.param("id") ?? "", ownerUserId),
      requireMessageSurfaceAccess(db, channelId, ownerUserId),
    ])
    if (!bot?.machineId) return c.json({ error: "bot not found" }, 404)
    if (!access.ok) return c.json({ error: "conversation not found" }, 404)
    const [machine, channel] = await Promise.all([
      queries.communityMachine.getMachineByIdForUser(db, ownerUserId, bot.machineId),
      queries.communityAgentInbox.resolveUnreadNoticeChannel(db, { channelId }, bot.id),
    ])
    if (!channel) return c.json({ error: "conversation not found" }, 404)
    if (machine?.status !== "online") return c.json({ error: "This machine is offline." }, 503)

    const statOp = await fetchTerminalFileOp(c.env, {
      machineId: machine.id,
      ownerUserId,
      botUserId: bot.id,
      channel,
      action: "stat",
      path: requestedPath,
    })
    if (statOp.status === 409) return c.json({ error: "Update Alook on this machine to download remote files.", code: "UPGRADE_REQUIRED" }, 409)
    if (!statOp.data) return c.json({ error: "Could not read remote file. Try again." }, 502)
    if (statOp.data.state !== "stat") {
      if (statOp.data.state === "not_found") return c.json({ error: "File not found." }, 404)
      if (statOp.data.state === "outside_workspace") return c.json({ error: "Path is outside workspace." }, 403)
      if (statOp.data.state === "not_configured") return c.json({ error: "Bot SSH is not configured." }, 404)
      return c.json({ error: "Remote host unreachable." }, 502)
    }

    const { filename, contentType, size, mtimeMs, etag } = statOp.data
    const quotedEtag = `"${etag}"`
    const lastModified = new Date(mtimeMs).toUTCString()
    const rangeHeader = c.req.header("range")
    const useRange = Boolean(rangeHeader) && matchesIfRange(c.req.header("if-range"), quotedEtag, lastModified)

    let start = 0
    let end = size > 0 ? size - 1 : -1
    let isPartial = false
    if (useRange && rangeHeader) {
      const parsedRange = parseSingleByteRange(rangeHeader, size)
      if (parsedRange.kind === "unsatisfiable") {
        return new Response(null, {
          status: 416,
          headers: {
            "Accept-Ranges": "bytes",
            "Content-Range": `bytes */${size}`,
            "Cache-Control": "private, no-store, max-age=0",
          },
        })
      }
      if (parsedRange.kind === "ok") {
        start = parsedRange.start
        end = parsedRange.end
        isPartial = true
      }
    }

    const totalToSend = size === 0 ? 0 : end - start + 1
    const headers: Record<string, string> = {
      "Content-Type": contentType || "application/octet-stream",
      "Content-Length": String(totalToSend),
      "Content-Disposition": contentDisposition("attachment", filename),
      "Accept-Ranges": "bytes",
      "ETag": quotedEtag,
      "Last-Modified": lastModified,
      "Cache-Control": "private, no-store, max-age=0",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    }
    if (isPartial) {
      headers["Content-Range"] = `bytes ${start}-${end}/${size}`
    }

    if (c.req.method === "HEAD" || totalToSend === 0) {
      return new Response(null, { status: isPartial ? 206 : 200, headers })
    }

    let cursor = start
    let remaining = totalToSend
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (remaining <= 0) {
          controller.close()
          return
        }
        const chunkLen = Math.min(TERMINAL_FILE_CHUNK_MAX_BYTES, remaining)
        const chunkOp = await fetchTerminalFileOp(c.env, {
          machineId: machine.id,
          ownerUserId,
          botUserId: bot.id,
          channel,
          action: "read_chunk",
          path: requestedPath,
          offset: cursor,
          length: chunkLen,
        })
        if (!chunkOp.data || chunkOp.data.state !== "chunk") {
          controller.error(new Error("Remote chunk read failed"))
          return
        }
        const bytes = new Uint8Array(Buffer.from(chunkOp.data.dataBase64, "base64"))
        if (bytes.byteLength === 0) {
          controller.error(new Error("Unexpected EOF while streaming remote file"))
          return
        }
        const slice = bytes.byteLength > remaining ? bytes.subarray(0, remaining) : bytes
        cursor += slice.byteLength
        remaining -= slice.byteLength
        controller.enqueue(slice)
        if (remaining <= 0) {
          controller.close()
        }
      },
    })

    return new Response(stream, { status: isPartial ? 206 : 200, headers })
  })
