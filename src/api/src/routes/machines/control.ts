import {
  StartupRequestSchema,
  createLogger,
  PhonePreviewRequestSchema,
  PhoneToolRequestSchema,
  PHONE_TOOL_TUNNEL_TIMEOUT_MS,
  MachineTunnelResFrameSchema,
  REMOTE_STARTUP_MIN_VERSION,
  formatHandle,
  isKnownRuntimeId,
  makeRuntimeConfig,
  releaseVersionGte,
  resolveModelConfig,
  SELF_UPDATE_MIN_DAEMON_VERSION,
} from "@alook/shared"
import {
  chooseScreenStep,
  getLocateModel,
  getScreenModel,
  locateOnScreen,
  ScreenLocateRequestSchema,
  ScreenStepRequestSchema,
  type ScreenPlatform,
} from "@alook/shared/screen-model"
import { queries } from "@alook/shared/db"
import { Hono, type Context } from "hono"
import { requireCommunityActor, requireHumanAuth } from "../../middleware/auth"
import { recordAnalyticsEvent } from "../../services/analytics"
import {
  pushBatchResetToMachine,
  pushMachineRefresh,
  pushMachineRuntimeUpdate,
  pushMachineStop,
  pushMachineUpdate,
  type ApiMachineLifecyclePushResult,
} from "../../services/bot-push"
import { isCookieHumanSameOrigin } from "../../services/session-auth"
import { wsDoFetch } from "../../services/ws-do-client"
import { getDb, getPrimaryDb } from "../../services/db"
import { generateApiId } from "../../services/member-dto"
import { checkRateLimit } from "../../services/rate-limit"
import type { AppEnv } from "../../types"
import { buildMachinePairPayload } from "./core"

const log = createLogger({ service: "api-machine-control" })

type OwnedMachine = NonNullable<
  Awaited<ReturnType<typeof queries.communityMachine.getMachineByIdForUser>>
>

async function resolveOnlineMachine(
  c: Context<AppEnv>,
  offlineMessage = "This machine is offline.",
): Promise<{ machine: OwnedMachine; machineId: string } | { response: Response }> {
  const human = c.get("humanAuth")!
  const machineId = c.req.param("id")
  if (!machineId) return { response: c.json({ error: "machine id is required" }, 400) }
  const machine = await queries.communityMachine.getMachineByIdForUser(
    getDb(c.env.DB),
    human.userId,
    machineId,
  )
  if (!machine) return { response: c.json({ error: "machine not found" }, 404) }
  if (machine.status !== "online") return { response: c.json({ error: offlineMessage }, 409) }
  return { machine, machineId }
}

async function resolveScreenDevice(c: Context<AppEnv>) {
  const actor = c.get("actor")!
  if (actor.kind !== "bot" || actor.delegatedByUserId) {
    return { response: c.json({ error: "forbidden: bot actor required" }, 403) }
  }
  if (!actor.isActive) return { response: c.json({ error: "forbidden: bot is inactive" }, 403) }
  const machineId = c.req.param("id")?.trim() ?? ""
  if (!machineId) return { response: c.json({ error: "machine id is required" }, 400) }
  const db = getPrimaryDb(c.env.DB)
  const [allowed, machine] = await Promise.all([
    queries.communityBot.hasBotMachineAccess(db, actor.ownerUserId, actor.userId, machineId),
    queries.communityMachine.getMachineByIdForUser(db, actor.ownerUserId, machineId),
  ])
  if (!allowed) {
    return { response: c.json({ error: "This bot is not allowed to access this device.", code: "DEVICE_ACCESS_DENIED" }, 403) }
  }
  if (!machine) return { response: c.json({ error: "machine not found" }, 404) }
  if (machine.platform !== "android" && machine.platform !== "darwin") {
    return { response: c.json({ error: "Select an Android phone or a Mac." }, 409) }
  }
  if (machine.status !== "online") return { response: c.json({ error: "This machine is offline." }, 503) }
  return { actor, machineId, platform: machine.platform as ScreenPlatform }
}

function lifecycleCommandResponse(
  c: Context<AppEnv>,
  result: ApiMachineLifecyclePushResult,
  messages: {
    deliveryError: string
    unsupported: { error: string; code?: string }
    offline: string
  },
): Response {
  if (result.deliveryError) return c.json({ error: messages.deliveryError }, 503)
  if (result.sent === 0) {
    return result.unsupported > 0
      ? c.json(messages.unsupported, 409)
      : c.json({ error: messages.offline }, 409)
  }
  return c.json({ dispatched: true }, 200)
}

export const machineControlRoutes = new Hono<AppEnv>()
  .post("/:id/phone-preview", requireHumanAuth(), async (c) => {
    c.header("Cache-Control", "private, no-store")
    const site = c.req.header("sec-fetch-site")
    if ((site && site !== "same-origin" && site !== "none") ||
        (c.req.header("origin") !== undefined && !isCookieHumanSameOrigin(c.req.raw, c.env.ALOOK_PUBLIC_URL))) {
      return c.json({ error: "Invalid request origin." }, 403)
    }
    const input = PhonePreviewRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({ error: "Invalid preview request." }, 400)
    const ownerUserId = c.get("humanAuth")!.userId
    if (input.data.ownerUserId !== ownerUserId) return c.json({ error: "Account changed." }, 403)
    const resolved = await resolveOnlineMachine(c)
    if ("response" in resolved) return resolved.response
    const { machineId, machine } = resolved
    if (machine.platform !== "android") return c.json({ error: "Select an Android phone." }, 409)
    const requestId = crypto.randomUUID()
    const result = await wsDoFetch(c.env, `/community-machine/by-id/${encodeURIComponent(machineId)}/tunnel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "machine:phone_preview", machineId, ownerUserId, requestId, action: input.data.action }),
    }, { label: "phone-preview", type: "rpc" })
    if (result.status === 409) return c.json({ error: "Update Alook on your phone to use preview." }, 409)
    const reply = MachineTunnelResFrameSchema.safeParse(await result.json().catch(() => null))
    const preview = reply.success && reply.data.requestId === requestId && reply.data.status === 200
      ? reply.data.phonePreview : undefined
    if (!result.ok || !preview || Boolean(preview.jpeg) !== (preview.available && input.data.action === "frame")) {
      return c.json({ error: "Could not read the virtual display. Try again." }, 502)
    }
    return c.json(preview)
  })
  .post("/:id/phone-tool", requireCommunityActor(), async (c) => {
    const input = PhoneToolRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({ error: "Invalid phone tool request." }, 400)
    const resolved = await resolveScreenDevice(c)
    if ("response" in resolved) return resolved.response
    const { actor, machineId } = resolved
    const requestId = crypto.randomUUID()
    const callId = input.data.callId ?? requestId
    const result = await wsDoFetch(
      c.env,
      `/community-machine/by-id/${encodeURIComponent(machineId)}/tunnel`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          type: "machine:phone_tool",
          requestId,
          machineId,
          ownerUserId: actor.ownerUserId,
          botUserId: actor.userId,
          callId,
          tool: input.data.tool,
          ...(input.data.arguments ? { arguments: input.data.arguments } : {}),
          ...(input.data.unattended !== undefined ? { unattended: input.data.unattended } : {}),
        }),
        signal: AbortSignal.timeout(PHONE_TOOL_TUNNEL_TIMEOUT_MS + 4_000),
      },
      { label: "phone-tool", type: "rpc" },
    )
    if (result.status === 409) {
      return c.json({ error: "Update Alook on this device to use screen control.", code: "UPGRADE_REQUIRED" }, 409)
    }
    if (result.status === 504) {
      return c.json({ error: "Phone tool call timed out.", code: "PHONE_TOOL_TIMEOUT" }, 504)
    }
    const reply = MachineTunnelResFrameSchema.safeParse(await result.json().catch(() => null))
    const phoneTool =
      reply.success && reply.data.requestId === requestId && reply.data.status === 200
        ? reply.data.phoneTool
        : undefined
    if (!result.ok || !phoneTool) {
      return c.json({ error: reply.success && reply.data.error ? reply.data.error : "Phone tool execution failed." }, 502)
    }
    return c.json({ callId, result: phoneTool.result }, 200)
  })
  .post("/:id/screen-step", requireCommunityActor(), async (c) => {
    const resolved = await resolveScreenDevice(c)
    if ("response" in resolved) return resolved.response
    const model = getScreenModel(c.env)
    if (!model) return c.json({ error: "Screen tasks are not set up on this server.", code: "SCREEN_MODEL_MISSING" }, 501)
    const input = ScreenStepRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({ error: "Invalid screen step request." }, 400)
    if (!(await checkRateLimit(c.env, "community:screenStep", resolved.actor.ownerUserId)).allowed) return c.json({ error: "too many requests" }, 429)
    try {
      return c.json({ action: await chooseScreenStep(model, resolved.platform, input.data, c.req.raw.signal) }, 200, { "Cache-Control": "no-store" })
    } catch (cause) {
      log.warn("screen_step_failed", { cause: cause instanceof Error ? cause.message : String(cause) })
      return c.json({ error: "The screen model did not answer." }, 502)
    }
  })
  .post("/:id/screen-locate", requireCommunityActor(), async (c) => {
    const resolved = await resolveScreenDevice(c)
    if ("response" in resolved) return resolved.response
    const model = getLocateModel(c.env)
    if (!model) return c.json({ error: "Screen tasks are not set up on this server.", code: "SCREEN_MODEL_MISSING" }, 501)
    const input = ScreenLocateRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({ error: "Invalid screen locate request." }, 400)
    if (!(await checkRateLimit(c.env, "community:screenStep", resolved.actor.ownerUserId)).allowed) return c.json({ error: "too many requests" }, 429)
    try {
      return c.json({ point: await locateOnScreen(model, input.data, c.req.raw.signal) }, 200, { "Cache-Control": "no-store" })
    } catch (cause) {
      log.warn("screen_locate_failed", { cause: cause instanceof Error ? cause.message : String(cause) })
      return c.json({ error: "The screen model did not answer." }, 502)
    }
  })
  .post("/:id/autostart", requireHumanAuth(), async (c) => {
    const input = StartupRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({ error: "Invalid startup request." }, 400)
    const ownerUserId = c.get("humanAuth")!.userId
    if (input.data.ownerUserId !== ownerUserId) return c.json({ error: "Account changed." }, 403)
    const resolved = await resolveOnlineMachine(c)
    if ("response" in resolved) return resolved.response
    const { machineId, machine } = resolved
    if (machine.platform !== "linux" || !releaseVersionGte(machine.daemonVersion, REMOTE_STARTUP_MIN_VERSION)) {
      return c.json({ error: "Update Alook on the Linux machine to manage startup." }, 409)
    }
    const requestId = crypto.randomUUID()
    const result = await wsDoFetch(c.env, `/community-machine/by-id/${encodeURIComponent(machineId)}/tunnel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "machine:autostart", machineId, ownerUserId, requestId, action: input.data.action }),
    }, { label: "machine-autostart", type: "rpc" })
    const reply = MachineTunnelResFrameSchema.safeParse(await result.json().catch(() => null))
    if (!result.ok || !reply.success || reply.data.requestId !== requestId || reply.data.status !== 200 ||
        reply.data.startup?.machineId !== machineId) {
      return c.json({ error: "Could not confirm startup on this machine. Refresh its status." }, 502)
    }
    return c.json(reply.data.startup)
  })
  .post("/:id/reconnect", requireHumanAuth(), async (c) => {
    const human = c.get("humanAuth")!
    const id = c.req.param("id")
    if (!id) return c.json({ error: "machine id is required" }, 400)
    const db = getPrimaryDb(c.env.DB)

    try {
      const token = await queries.communityMachine.createReconnectPairingToken(db, human.userId, id)
      return c.json(buildMachinePairPayload(token, c.env), 200)
    } catch (err) {
      if (err instanceof queries.productPlan.MachineLimitReachedError) {
        recordAnalyticsEvent(c.env, { kind: "operation", name: "machine.enroll", actorId: human.userId, surface: "paywall", target: err.capacity.plan.id, outcome: "error", errorCode: "machine_limit_reached" })
        return c.json({ error: "MACHINE_LIMIT_REACHED", machineCapacity: err.capacity }, 409)
      }
      if (err instanceof queries.productPlan.ProductEntitlementUnavailableError) {
        return c.json({ error: "MACHINE_LIMIT_UNAVAILABLE" }, 503)
      }
      if (err instanceof Error && /not owned by user/.test(err.message)) {
        return c.json({ error: "machine not found" }, 404)
      }
      throw err
    }
  })
  .post("/:id/refresh", requireHumanAuth(), async (c) => {
    const resolved = await resolveOnlineMachine(c)
    if ("response" in resolved) return resolved.response
    const result = await pushMachineRefresh(c.env, resolved.machineId)
    return lifecycleCommandResponse(c, result, {
      deliveryError: "Couldn't restart Alook on this machine. Try again.",
      unsupported: { error: "Update Alook on this machine before using remote restart." },
      offline: "This machine is offline.",
    })
  })
  .post("/:id/reset-agents", requireHumanAuth(), async (c) => {
    const human = c.get("humanAuth")!
    const machineId = c.req.param("id")
    if (!machineId) return c.json({ error: "machine id is required" }, 400)
    const db = getDb(c.env.DB)

    const machine = await queries.communityMachine.getMachineByIdForUser(
      db,
      human.userId,
      machineId,
    )
    if (!machine) return c.json({ error: "machine not found" }, 404)

    const bots = await queries.communityBot.listBotsForMachine(db, machineId)
    if (bots.length === 0) return c.json({ dispatched: 0 }, 200)

    const resets = bots.map((bot) => ({
      agentId: bot.id,
      config: makeRuntimeConfig({
        runtime: bot.runtime,
        model: resolveModelConfig(bot.modelName),
        reasoningEffort: bot.reasoningEffort ?? undefined,
        runtimeConfigRevision: bot.runtimeConfigRevision,
        agentName: bot.name,
        agentHandle: `@${formatHandle(bot.name, bot.discriminator)}`,
      }),
      launchId: generateApiId(),
    }))

    const { sent } = await pushBatchResetToMachine(c.env, machineId, resets)
    if (sent === 0) {
      return c.json(
        { error: "This machine is offline — reconnect it before resetting bots." },
        409,
      )
    }
    return c.json({ dispatched: resets.length }, 200)
  })
  .post("/:id/stop", requireHumanAuth(), async (c) => {
    const resolved = await resolveOnlineMachine(c)
    if ("response" in resolved) return resolved.response
    const result = await pushMachineStop(c.env, resolved.machineId)
    return lifecycleCommandResponse(c, result, {
      deliveryError: "Couldn't disconnect this machine. Try again.",
      unsupported: { error: "Update Alook on this machine before disconnecting remotely." },
      offline: "This machine is offline.",
    })
  })
  .post("/:id/update", requireHumanAuth(), async (c) => {
    const offlineMessage = "This machine is offline — reconnect it before updating."
    const resolved = await resolveOnlineMachine(c, offlineMessage)
    if ("response" in resolved) return resolved.response
    if (!releaseVersionGte(resolved.machine.daemonVersion, SELF_UPDATE_MIN_DAEMON_VERSION)) {
      return c.json(
        { error: "Update Alook on this machine manually before using remote updates." },
        409,
      )
    }
    const result = await pushMachineUpdate(c.env, resolved.machineId)
    if (result.deliveryError) return c.json({ error: "Couldn't start the update on this machine. Try again." }, 503)
    if (result.sent === 0) return c.json({ error: offlineMessage }, 409)
    return c.json({ dispatched: true }, 200)
  })
  .post(
    "/:id/runtimes/:runtimeId/update",
    async (c, next) => {
      const token = /^\s*Bearer\s+(\S+)/i.exec(c.req.raw.headers.get("Authorization") ?? "")?.[1]
      if (token && (token.startsWith("cmk_") || token.startsWith("crk_"))) {
        return c.json({ error: "forbidden: owner human session required" }, 403)
      }
      await next()
    },
    requireHumanAuth(),
    async (c) => {
      const human = c.get("humanAuth")!
      if (human.user.isBot) {
        return c.json({ error: "Bots can't update AI agents." }, 403)
      }
      const runtimeId = c.req.param("runtimeId")
      if (!c.req.param("id")) return c.json({ error: "machine id is required" }, 400)
      if (!runtimeId || !isKnownRuntimeId(runtimeId)) {
        return c.json({ error: "Unsupported AI agent.", code: "UNSUPPORTED_RUNTIME" }, 400)
      }

      const offlineMessage = "This machine is offline — reconnect it before updating."
      const resolved = await resolveOnlineMachine(c, offlineMessage)
      if ("response" in resolved) return resolved.response
      const runtime = resolved.machine.availableRuntimes.find((entry) => entry.id === runtimeId)
      if (!runtime) {
        return c.json({ error: "This AI agent isn't installed on this machine.", code: "RUNTIME_NOT_FOUND" }, 404)
      }
      if (runtime.updateCapability && runtime.updateCapability !== "supported") {
        return c.json(
          { error: "This AI agent can't be updated automatically.", code: "RUNTIME_UPDATE_UNSUPPORTED" },
          409,
        )
      }

      const result = await pushMachineRuntimeUpdate(c.env, resolved.machineId, runtimeId)
      return lifecycleCommandResponse(c, result, {
        deliveryError: "Couldn't start the AI agent update. Try again.",
        unsupported: {
          error: "Update Alook on this machine before updating AI agents remotely.",
          code: "DAEMON_UPDATE_REQUIRED",
        },
        offline: offlineMessage,
      })
    },
  )
