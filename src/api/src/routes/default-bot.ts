import { queries } from "@alook/shared/db"
import { Hono } from "hono"
import { z } from "zod"
import { requireCommunityActor, requireHumanAuth } from "../middleware/auth"
import { getDb, getPrimaryDb } from "../services/db"
import { scheduleOwnerUserId } from "../services/schedule"
import type { AppEnv } from "../types"
import { parseValidatedJsonBody } from "./route-helpers"

/** The bot that calls, quick chat and sharing use when the owner names none. Only the owner chooses it. */
export const defaultBotRoutes = new Hono<AppEnv>()
  .get("/", requireCommunityActor({ allowWorkThreadMachine: true }), async (c) =>
    c.json({ botId: await queries.communityDefaultBot.get(getDb(c.env.DB), scheduleOwnerUserId(c.get("actor")!)) }))
  .put("/", requireHumanAuth(), async (c) => {
    const [body, error] = await parseValidatedJsonBody(c.req.raw, z.strictObject({ botId: z.string().min(1).max(128) }), "invalid bot", "invalid JSON")
    if (error) return error
    const { userId } = c.get("humanAuth")!
    const db = getPrimaryDb(c.env.DB)
    if (!await queries.communityBot.getBotOwnedBy(db, body.botId, userId)) return c.json({ error: "bot not found" }, 404)
    await queries.communityDefaultBot.set(db, userId, body.botId)
    return c.json({ botId: body.botId })
  })
