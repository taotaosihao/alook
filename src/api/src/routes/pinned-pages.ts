import { PINNED_PAGE_LIMIT, PinnedPageCreateRequestSchema } from "@alook/shared"
import { queries } from "@alook/shared/db"
import { Hono } from "hono"
import { requireHumanAuth } from "../middleware/auth"
import { getPrimaryDb } from "../services/db"
import type { AppEnv } from "../types"
import { parseValidatedJsonBody } from "./route-helpers"

const pins = queries.communityPinnedPage

export const pinnedPagesRoutes = new Hono<AppEnv>()
  .use("*", requireHumanAuth())
  .get("/", async (c) => {
    const rows = await pins.listPinnedPages(getPrimaryDb(c.env.DB), c.get("humanAuth")!.userId)
    return c.json({ pages: rows.map(pins.presentPinnedPage) })
  })
  .post("/", async (c) => {
    const [body, error] = await parseValidatedJsonBody(c.req.raw, PinnedPageCreateRequestSchema, "invalid pinned page", "invalid JSON")
    if (error) return error
    const saved = await pins.savePinnedPage(getPrimaryDb(c.env.DB), c.get("humanAuth")!.userId, body)
    if (!saved) return c.json({ error: `up to ${PINNED_PAGE_LIMIT} pages can be pinned` }, 409)
    return c.json({ page: pins.presentPinnedPage(saved) }, 201)
  })
  .delete("/:id", async (c) => {
    const removed = await pins.deletePinnedPage(getPrimaryDb(c.env.DB), c.get("humanAuth")!.userId, c.req.param("id"))
    return removed ? c.json({ ok: true }) : c.json({ error: "pinned page not found" }, 404)
  })
