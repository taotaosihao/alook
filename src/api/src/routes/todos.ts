import { withIdempotency } from "../services/idempotency"
import { Hono, type Context } from "hono"
import { queries } from "@alook/shared/db"
import { TodoCreateRequestSchema, TodoUpdateRequestSchema } from "@alook/shared"
import { requireCommunityActor, requireHumanAuth } from "../middleware/auth"
import { scheduleOwnerUserId } from "../services/schedule"
import { wsDoFetch } from "../services/ws-do-client"
import { getDb, getPrimaryDb } from "../services/db"
import { parseValidatedJsonBody, requireBotActor } from "./route-helpers"
import type { AppEnv } from "../types"

async function confirmTodoAlarm(c: Context<AppEnv>, owner: string, response: Response): Promise<Response> {
  if (!response.ok) return response
  const payload = await response.clone().json() as { todo: { id: string } }
  try {
    const synced = await wsDoFetch(c.env, `/owner-schedule/${encodeURIComponent(owner)}/sync-alarm`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ownerUserId: owner }),
    }, { label: owner, type: "owner-schedule" })
    await synced.body?.cancel()
    if (!synced.ok) throw new Error("todo alarm sync failed")
    return response
  } catch {
    const code = "TODO_REMINDER_UNCONFIRMED"
    return c.json({
      error: "Todo saved, but reminder scheduling is unconfirmed",
      code,
      details: [code, payload.todo.id],
      todo: payload.todo,
      hint: `待办 ${payload.todo.id} 已保存。不要再次 add；用 alook todo update ${payload.todo.id} --due-at <原时间> 重试，或 --clear-due 清除提醒。`,
    }, 503)
  }
}

export const todosRoutes = new Hono<AppEnv>()
  .get("/", requireCommunityActor({ allowWorkThreadMachine: true }), async (c) => {
    const owner = scheduleOwnerUserId(c.get("actor")!)
    const completed = c.req.query("completed") === "1"
    const raw = c.req.query("cursor")
    const parts = raw?.split("|")
    if (parts && (parts.length !== 2 || !Number.isSafeInteger(Number(parts[0])) || !parts[1] || parts[1].length > 100)) return c.json({ error: "invalid cursor" }, 400)
    const rows = await queries.communityTodo.list(getDb(c.env.DB), owner, completed, parts ? { at: Number(parts[0]), id: parts[1]! } : undefined)
    const page = rows.slice(0, 200)
    const last = page.at(-1)
    return c.json({ todos: page.map(queries.communityTodo.presentTodo), hasMore: rows.length > 200, nextCursor: rows.length > 200 && last ? `${last.createdAtMs}|${last.id}` : null })
  })
  .post("/", requireCommunityActor(), async (c) => {
    const gate = requireBotActor(c.get("actor")!)
    if (!gate.ok) return gate.response
    const response = await withIdempotency(c.req.raw, { resolveDb: () => getPrimaryDb(c.env.DB), userId: gate.bot.userId, routeScope: "/api/community/todos" }, async () => {
      const [body, error] = await parseValidatedJsonBody(c.req.raw, TodoCreateRequestSchema, "invalid todo", "invalid JSON")
      if (error) return error
      const db = getPrimaryDb(c.env.DB)
      const owner = gate.bot.ownerUserId
      if (!await queries.communityBot.getBotOwnedBy(db, gate.bot.userId, owner)) return c.json({ error: "bot unavailable" }, 403)
      const dm = await queries.communityDm.createOrGetDM(db, { userId1: owner, userId2: gate.bot.userId })
      const todo = await queries.communityTodo.add(db, owner, gate.bot.userId, dm.id, body)
      return c.json({ todo: queries.communityTodo.presentTodo(todo) }, 201)
    })
    if (!response.ok) return response
    const saved = await response.clone().json() as { todo: { dueAt: string | null } }
    return saved.todo.dueAt ? confirmTodoAlarm(c, gate.bot.ownerUserId, response) : response
  })
  .patch("/:id", requireCommunityActor(), async (c) => {
    const owner = scheduleOwnerUserId(c.get("actor")!)
    const [body, error] = await parseValidatedJsonBody(c.req.raw, TodoUpdateRequestSchema, "invalid todo update", "invalid JSON")
    if (error) return error
    const todo = await queries.communityTodo.update(getPrimaryDb(c.env.DB), owner, c.req.param("id"), body)
    if (!todo) return c.json({ error: "todo not found" }, 404)
    const response = c.json({ todo: queries.communityTodo.presentTodo(todo) })
    return body.dueAt !== undefined || body.status !== undefined ? confirmTodoAlarm(c, owner, response) : response
  })
  .delete("/:id", requireHumanAuth(), async (c) => {
    const removed = await queries.communityTodo.remove(getPrimaryDb(c.env.DB), c.get("humanAuth")!.userId, c.req.param("id"))
    return removed ? c.json({ ok: true }) : c.json({ error: "todo not found" }, 404)
  })
  .post("/:id/retry-reminder", requireCommunityActor(), async (c) => {
    const owner = scheduleOwnerUserId(c.get("actor")!)
    const todo = await queries.communityTodo.get(getPrimaryDb(c.env.DB), owner, c.req.param("id"))
    if (!todo) return c.json({ error: "todo not found" }, 404)
    return confirmTodoAlarm(c, owner, c.json({ todo: queries.communityTodo.presentTodo(todo) }))
  })
