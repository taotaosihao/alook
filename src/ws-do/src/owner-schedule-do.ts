import { buildUnreadWakeCommand } from "@alook/shared/wake-dispatch"
import { DurableObject } from "cloudflare:workers"
import { createDb, queries, withD1Retry } from "@alook/shared/db"
import { createLogger, WS_EVENTS, type HostCommand } from "@alook/shared"
import {
  createPrivateInboxDispatchCache,
  dispatchBotPrivateInboxEvent,
  resyncBotPrivateInboxForBots,
  type BotAuditWakeBroadcastEvent,
  type PrivateInboxDispatchCache,
} from "@alook/shared/bot-private-inbox-dispatch"
import { createInternalBrowserBroadcastRequest } from "./internal-user-broadcast"
import { scheduleAutoWakeCloudEnv } from "./services/cloud-env-wake"
import { settleWithConcurrency } from "./settle-in-batches"

const log = createLogger({ service: "owner-schedule-do" })

const OWNER_USER_ID_KEY = "ownerUserId"
const ALARM_EVENT_BATCH_LIMIT = 25
const RESYNC_RUN_BATCH_LIMIT = 50
const TODO_RETRY_DELAY_MS = 60_000

type ScheduleChangeReason = "created" | "updated" | "deleted" | "run_updated"

export class OwnerScheduleDurableObject extends DurableObject<Env> {
  private readonly inFlightRuns = new Set<string>()

  private async syncAlarmFromD1(ownerUserId: string, nowMs: number, overdueTodoRetryMs = nowMs): Promise<number | null> {
    const db = createDb(this.env.DB)
    const [scheduleAlarm, todoAlarm] = await Promise.all([
      withD1Retry(() => queries.communitySchedule.getEarliestNextRunMs(db, ownerUserId), { route: "owner-schedule:earliest-next-run" }),
      withD1Retry(() => queries.communityTodo.earliest(db, ownerUserId), { route: "owner-schedule:earliest-todo" }),
    ])
    const nextTodoAlarm = todoAlarm !== null && todoAlarm <= nowMs ? overdueTodoRetryMs : todoAlarm
    const times = [scheduleAlarm, nextTodoAlarm].filter((value): value is number => value !== null)
    const nextAlarmMs = times.length ? Math.min(...times) : null
    if (nextAlarmMs !== null) {
      await Promise.all([
        this.ctx.storage.put(OWNER_USER_ID_KEY, ownerUserId),
        this.ctx.storage.setAlarm(Math.max(nextAlarmMs, nowMs)),
      ])
      return nextAlarmMs
    }
    await Promise.all([
      this.ctx.storage.deleteAlarm(),
      this.ctx.storage.deleteAll(),
    ])
    return null
  }

  private async notifyOwnerChanged(
    ownerUserId: string,
    eventId: string,
    reason: ScheduleChangeReason,
  ): Promise<void> {
    try {
      const doId = this.env.WS_DO.idFromName("user:" + ownerUserId)
      const stub = this.env.WS_DO.get(doId)
      await stub.fetch(
        createInternalBrowserBroadcastRequest(ownerUserId, {
          type: WS_EVENTS.SCHEDULE_CHANGED,
          eventId,
          reason,
        }),
      )
    } catch (err) {
      log.warn("schedule_owner_broadcast_failed", { ownerUserId, eventId, reason, err: String(err) })
    }
  }

  private async broadcastBotAuditEvent(event: BotAuditWakeBroadcastEvent): Promise<void> {
    try {
      const doId = this.env.WS_DO.idFromName("user:" + event.ownerUserId)
      const stub = this.env.WS_DO.get(doId)
      await stub.fetch(
        createInternalBrowserBroadcastRequest(event.ownerUserId, {
          type: WS_EVENTS.BOT_AUDIT_EVENT,
          botId: event.botId,
          id: event.id,
          kind: event.kind,
          payload: event.payload,
          sessionId: null,
          launchId: event.launchId,
          createdAt: event.createdAt,
        }),
      )
    } catch (err) {
      log.warn("private_inbox_audit_broadcast_failed", {
        ownerUserId: event.ownerUserId,
        botId: event.botId,
        err: String(err),
      })
    }
  }

  private async pushAgentEventToMachine(
    machineId: string,
    command: HostCommand,
    doNamesCache?: Map<string, Promise<string[]>>,
  ): Promise<{ sent: number }> {
    const db = createDb(this.env.DB)
    let doNamesPromise = doNamesCache?.get(machineId)
    if (!doNamesPromise) {
      doNamesPromise = withD1Retry(
        () => queries.communityMachine.getActiveDoNamesForMachine(db, machineId),
        { route: "owner-schedule:machine-do-names" },
      )
      if (doNamesCache) {
        const tracked = doNamesPromise
        doNamesCache.set(machineId, tracked)
        tracked.catch(() => {
          if (doNamesCache.get(machineId) === tracked) {
            doNamesCache.delete(machineId)
          }
        })
      }
    }
    const doNames = await doNamesPromise
    if (doNames.length === 0) return { sent: 0 }

    const bodyText = JSON.stringify(command)
    const counts = await Promise.all(
      doNames.map(async (doName) => {
        const doId = this.env.WS_DO.idFromName("community-machine:" + doName)
        const stub = this.env.WS_DO.get(doId)
        try {
          const res = await stub.fetch(
            new Request("http://internal/push", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: bodyText,
            }),
          )
          if (!res.ok) return 0
          const receipt = (await res.json()) as { sent?: unknown }
          if (typeof receipt.sent === "number" && Number.isSafeInteger(receipt.sent) && receipt.sent >= 0) {
            return receipt.sent
          }
          return 0
        } catch (err) {
          log.warn("schedule_machine_push_failed", { machineId, doName, err: String(err) })
          return 0
        }
      }),
    )
    let sent = 0
    for (const count of counts) sent += count
    if (sent === 0) {
      scheduleAutoWakeCloudEnv(this.env, machineId, log, (p) => this.ctx.waitUntil(p))
    }
    return { sent }
  }

  private async dispatchPendingRun(
    claimed: queries.communitySchedule.ClaimedScheduleOccurrence,
    ownerUserId: string,
    doNamesCache?: Map<string, Promise<string[]>>,
    dispatchCache?: PrivateInboxDispatchCache,
  ): Promise<"dispatched" | "pending" | "blocked_access" | "skipped"> {
    const { run } = claimed
    if (this.inFlightRuns.has(run.id)) return "skipped"
    this.inFlightRuns.add(run.id)
    try {
      const db = createDb(this.env.DB)
      const event =
        claimed.inboxEvent
        ?? (
          await withD1Retry(
            () =>
              queries.communityBotPrivateInbox.enqueuePrivateInboxEvent(db, {
                ownerUserId,
                botUserId: run.botUserId,
                sourceKind: "schedule",
                sourceId: run.eventId,
                sourceRefId: run.id,
                dedupeKey: String(run.scheduledAtMs),
                eventType: "schedule.triggered",
                summary: run.titleSnapshot,
                promptText: "",
                status: "pending",
                nowMs: run.createdAtMs,
              }),
            { route: "owner-schedule:enqueue-private-inbox" },
          )
        ).event
      if (event.status !== "pending") return "skipped"

      const result = await dispatchBotPrivateInboxEvent(
        db,
        (machineId, command) => this.pushAgentEventToMachine(machineId, command, doNamesCache),
        event,
        {
          notifyScheduleChange: (ownerId, eventId, reason) =>
            this.notifyOwnerChanged(ownerId, eventId, reason),
          broadcastBotAuditEvent: (auditEvent) => this.broadcastBotAuditEvent(auditEvent),
          dispatchCache,
          prefetchedEvent: claimed.event,
        },
      )
      if (result.outcome === "dispatched") return "dispatched"
      if (result.outcome === "blocked_access") return "blocked_access"
      if (result.outcome === "pending") return "pending"
      return "skipped"
    } catch (err) {
      log.warn("schedule_run_dispatch_failed", { runId: run.id, eventId: run.eventId, err: String(err) })
      return "pending"
    } finally {
      this.inFlightRuns.delete(run.id)
    }
  }

  async alarm(): Promise<void> {
    const ownerUserId = await this.ctx.storage.get<string>(OWNER_USER_ID_KEY)
    if (!ownerUserId) {
      await this.ctx.storage.deleteAll()
      return
    }

    const db = createDb(this.env.DB)
    const nowMs = Date.now()
    // A todo that cannot be delivered must not hold back the owner's schedule or re-arm the alarm at once.
    let retryTodosLater = false
    const dueTodos = await withD1Retry(
      () => queries.communityTodo.due(db, ownerUserId, nowMs),
      { route: "owner-schedule:list-due-todos" },
    ).catch((error: unknown) => {
      retryTodosLater = true
      log.warn("todo_list_due_failed", { ownerUserId, error: String(error) })
      return []
    })
    for (const todo of dueTodos) {
      const message = await queries.communityTodo.deliver(db, ownerUserId, todo, nowMs).catch((error: unknown) => {
        log.warn("todo_deliver_failed", { todoId: todo.id, error: String(error) })
        return null
      })
      if (!message) {
        retryTodosLater = true
        continue
      }
      try {
        const wake = await buildUnreadWakeCommand(db, { messageId: message.id, botUserId: todo.botUserId })
        if (wake.state === "ready") await this.pushAgentEventToMachine(wake.machineId, wake.command)
      } catch (error) {
        log.warn("todo_wake_failed", { todoId: todo.id, error: String(error) })
      }
      await Promise.all([ownerUserId, todo.botUserId].map(async (userId) => {
        try {
          const stub = this.env.WS_DO.get(this.env.WS_DO.idFromName("user:" + userId))
          const response = await stub.fetch(createInternalBrowserBroadcastRequest(userId, { type: WS_EVENTS.UNREAD_BUMP, userId, channelId: todo.channelId }))
          await response.body?.cancel()
          if (!response.ok) throw new Error("todo unread broadcast rejected")
        } catch (error) {
          log.warn("todo_unread_broadcast_failed", { todoId: todo.id, userId, error: String(error) })
        }
      }))
    }
    const dueEvents = await withD1Retry(
      () => queries.communitySchedule.listDueEventsForOwner(db, ownerUserId, nowMs, ALARM_EVENT_BATCH_LIMIT),
      { route: "owner-schedule:list-due" },
    )

    const claimed = dueEvents.length > 0
      ? await queries.communitySchedule.claimDueEventOccurrences(db, dueEvents, nowMs, {
          withRetry: (op, route) => withD1Retry(op, { route }),
        })
      : []
    const runsToDispatch = claimed.filter((item) => item.run.status === "pending")

    await this.syncAlarmFromD1(ownerUserId, nowMs, retryTodosLater ? nowMs + TODO_RETRY_DELAY_MS : nowMs)

    const doNamesCache = new Map<string, Promise<string[]>>()
    const dispatchCache = createPrivateInboxDispatchCache()
    const runsByBot = new Map<string, queries.communitySchedule.ClaimedScheduleOccurrence[]>()
    for (const item of runsToDispatch) {
      const list = runsByBot.get(item.run.botUserId)
      if (list) list.push(item)
      else runsByBot.set(item.run.botUserId, [item])
    }
    await settleWithConcurrency([...runsByBot.values()], async (queue) => {
      for (const item of queue) {
        await this.dispatchPendingRun(item, ownerUserId, doNamesCache, dispatchCache)
      }
    }, 6)
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname === "/sync-alarm" && request.method === "POST") {
      return this.handleSyncAlarm(request)
    }
    if (url.pathname === "/resync-bots" && request.method === "POST") {
      return this.handleResyncBots(request)
    }
    return Response.json({ error: "not found" }, { status: 404 })
  }

  private async hasOwnerMismatch(
    request: Request,
    bodyOwnerUserId: string | undefined,
  ): Promise<boolean> {
    const expectedOwnerUserId =
      request.headers.get("X-Alook-Schedule-Owner")?.trim()
      || (await this.ctx.storage.get<string>(OWNER_USER_ID_KEY))
    return Boolean(expectedOwnerUserId && bodyOwnerUserId !== expectedOwnerUserId)
  }

  private async handleSyncAlarm(request: Request): Promise<Response> {
    let body: {
      ownerUserId?: string
      eventId?: string
      reason?: ScheduleChangeReason
    }
    try {
      body = (await request.json()) as typeof body
    } catch {
      return Response.json({ error: "invalid json" }, { status: 400 })
    }
    if (!body.ownerUserId) {
      return Response.json({ error: "missing ownerUserId" }, { status: 400 })
    }
    if (await this.hasOwnerMismatch(request, body.ownerUserId)) {
      return Response.json({ error: "owner mismatch" }, { status: 403 })
    }

    const nextAlarmMs = await this.syncAlarmFromD1(body.ownerUserId, Date.now())
    if (body.eventId && body.reason) {
      await this.notifyOwnerChanged(body.ownerUserId, body.eventId, body.reason)
    }
    return Response.json({ nextAlarmMs })
  }

  private async handleResyncBots(request: Request): Promise<Response> {
    let body: { ownerUserId?: string; botIds?: string[] }
    try {
      body = (await request.json()) as typeof body
    } catch {
      return Response.json({ error: "invalid json" }, { status: 400 })
    }
    const ownerUserId = body.ownerUserId
    if (await this.hasOwnerMismatch(request, ownerUserId)) {
      return Response.json({ error: "owner mismatch" }, { status: 403 })
    }
    const botIds = Array.isArray(body.botIds)
      ? body.botIds.filter((id): id is string => typeof id === "string" && id.length > 0)
      : []
    if (!ownerUserId || botIds.length === 0) {
      return Response.json({ attempted: 0, dispatched: 0, blocked: 0 })
    }

    const db = createDb(this.env.DB)
    await this.syncAlarmFromD1(ownerUserId, Date.now())
    const doNamesCache = new Map<string, Promise<string[]>>()
    const result = await resyncBotPrivateInboxForBots(
      db,
      (machineId, command) => this.pushAgentEventToMachine(machineId, command, doNamesCache),
      ownerUserId,
      botIds,
      {
        limitPerBot: RESYNC_RUN_BATCH_LIMIT,
        notifyScheduleChange: (ownerId, eventId, reason) =>
          this.notifyOwnerChanged(ownerId, eventId, reason),
        broadcastBotAuditEvent: (auditEvent) => this.broadcastBotAuditEvent(auditEvent),
      },
    )

    return Response.json({
      attempted: result.attempted,
      dispatched: result.dispatched,
      blocked: result.blocked,
    })
  }
}
