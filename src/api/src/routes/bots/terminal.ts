import { MachineTunnelResFrameSchema, TerminalPreviewRequestSchema } from "@alook/shared"
import { queries } from "@alook/shared/db"
import { Hono } from "hono"
import { requireHumanAuth } from "../../middleware/auth"
import { getDb } from "../../services/db"
import { requireMessageSurfaceAccess } from "../../services/permissions"
import { isForeignPageRequest } from "../../services/session-auth"
import { wsDoFetch } from "../../services/ws-do-client"
import type { AppEnv } from "../../types"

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
