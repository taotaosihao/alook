import { CallQuickRequestSchema, createLogger } from "@alook/shared"
import { queries } from "@alook/shared/db"
import { Hono } from "hono"
import { requireHumanAuth } from "../middleware/auth"
import { getQuickModel, streamQuickAnswer } from "../services/call-quick"
import { getDb } from "../services/db"
import { checkRateLimit } from "../services/rate-limit"
import type { AppEnv } from "../types"
import { parseValidatedJsonBody } from "./route-helpers"

const log = createLogger({ service: "api-community-calls-routes" })

export const callsRoutes = new Hono<AppEnv>()
  .post("/quick", requireHumanAuth(), async (c) => {
    const model = getQuickModel(c.env)
    if (!model) return c.json({ error: "quick answers are not set up" }, 501)
    const [body, error] = await parseValidatedJsonBody(c.req.raw, CallQuickRequestSchema, "invalid call request", "invalid JSON")
    if (error) return error
    const { userId } = c.get("humanAuth")!
    // The server owner pays for each answer, so only a bot's owner gets them.
    const [bot, rate] = await Promise.all([
      queries.communityBot.getBotOwnedBy(getDb(c.env.DB), body.botUserId, userId),
      checkRateLimit(c.env, "community:callQuick", userId),
    ])
    if (!bot) return c.json({ error: "bot not found" }, 404)
    if (!rate.allowed) return c.json({ error: "too many requests" }, 429)
    try {
      const answer = await streamQuickAnswer(model, bot.name, body)
      if (!answer) return c.json({ error: "quick answer took too long" }, 504)
      return c.body(answer, 200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" })
    } catch (cause) {
      log.warn("call_quick_failed", { cause: cause instanceof Error ? cause.message : String(cause) })
      return c.json({ error: "quick answer failed" }, 502)
    }
  })
