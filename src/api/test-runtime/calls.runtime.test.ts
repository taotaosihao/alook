/// <reference types="@cloudflare/vitest-plugin/types" />

import { env, exports } from "cloudflare:workers"
import { queries } from "@alook/shared/db"
import { afterEach, expect, it, vi } from "vitest"
import { callsRoutes } from "../src/routes/calls"
import { getPrimaryDb } from "../src/services/db"
import type { ApiEnv } from "../src/types"
import { createRuntimeHuman, getRuntimeWorker } from "./helpers"

const runtimeEnv = env as unknown as ApiEnv & { BETTER_AUTH_SECRET: string }
const origin = "https://alook.ai"
const configured = { ...runtimeEnv, CALL_QUICK_BASE_URL: "https://model.test/v1", CALL_QUICK_API_KEY: "key", CALL_QUICK_MODEL: "fast" }

afterEach(() => { vi.unstubAllGlobals() })

function ask(session: Awaited<ReturnType<typeof createRuntimeHuman>>, body: unknown) {
  return new Request(`${origin}/quick`, {
    method: "POST",
    headers: session.headers({ Origin: origin, "Content-Type": "application/json" }),
    body: JSON.stringify(body),
  })
}

it("streams a quick answer only to the bot's owner", async () => {
  const owner = await createRuntimeHuman(runtimeEnv.DB, runtimeEnv.BETTER_AUTH_SECRET, { name: "Call Owner" })
  const other = await createRuntimeHuman(runtimeEnv.DB, runtimeEnv.BETTER_AUTH_SECRET, { name: "Call Other" })
  const db = getPrimaryDb(runtimeEnv.DB)
  const { tokenId } = await queries.communityMachine.createPairingToken(db, owner.user.id)
  const machine = await queries.communityMachineSession.transitionMachineSessionEpoch(db, { type: "rotate", tokenId, metadata: { hostname: "call-host", platform: "linux" } })
  const { botId } = await queries.communityBot.createBot(db, { ownerId: owner.user.id, machineId: machine.machineId, name: "Caller Bot", runtime: "claude" })
  const fetchModel = vi.fn(() => Promise.resolve(new Response('data: {"choices":[{"delta":{"content":"Yes."}}]}\n\ndata: [DONE]\n\n')))
  vi.stubGlobal("fetch", fetchModel)
  const body = { botUserId: botId, text: "Ready?", history: [], pictures: [] }

  const answer = await callsRoutes.fetch(ask(owner, body), configured)
  expect(answer.status).toBe(200)
  await expect(answer.text()).resolves.toBe("Yes.")
  expect((await callsRoutes.fetch(ask(other, body), configured)).status).toBe(404)
  expect((await callsRoutes.fetch(ask(owner, { ...body, pictures: ["not a picture"] }), configured)).status).toBe(400)
  expect((await callsRoutes.fetch(new Request(`${origin}/quick`, { method: "POST" }), configured)).status).toBe(401)
  expect(fetchModel).toHaveBeenCalledOnce()

  vi.unstubAllGlobals()
  const unset = ask(owner, body)
  expect((await getRuntimeWorker(exports).fetch(new Request(`${origin}/api/community/calls/quick`, unset))).status).toBe(501)
})

it("opens a live session only for the bot's owner", async () => {
  const owner = await createRuntimeHuman(runtimeEnv.DB, runtimeEnv.BETTER_AUTH_SECRET, { name: "Live Owner" })
  const other = await createRuntimeHuman(runtimeEnv.DB, runtimeEnv.BETTER_AUTH_SECRET, { name: "Live Other" })
  const db = getPrimaryDb(runtimeEnv.DB)
  const { tokenId } = await queries.communityMachine.createPairingToken(db, owner.user.id)
  const machine = await queries.communityMachineSession.transitionMachineSessionEpoch(db, { type: "rotate", tokenId, metadata: { hostname: "live-host", platform: "linux" } })
  const { botId } = await queries.communityBot.createBot(db, { ownerId: owner.user.id, machineId: machine.machineId, name: "Live Bot", runtime: "claude" })
  let status = 200
  const prepared: { path: string; body: unknown }[] = []
  const service = {
    fetch: (url: string, init: RequestInit) => {
      if (url.includes("/rate-limit/")) return runtimeEnv.WS_DO_WORKER!.fetch(url, init)
      prepared.push({ path: new URL(url).pathname, body: JSON.parse(String(init.body)) })
      return Promise.resolve(Response.json({}, { status }))
    },
  }
  const open = (session: typeof owner) => callsRoutes.fetch(new Request(`${origin}/session`, {
    method: "POST",
    headers: session.headers({ Origin: origin, "Content-Type": "application/json" }),
    body: JSON.stringify({ botUserId: botId }),
  }), { ...runtimeEnv, WS_DO_WORKER: service })

  const response = await open(owner)
  expect(response.status).toBe(201)
  const { id } = await response.json<{ id: string }>()
  expect(prepared).toEqual([{ path: `/calls/${id}/prepare`, body: { botName: "Live Bot" } }])
  expect((await open(other)).status).toBe(404)
  expect(prepared).toHaveLength(1)
  status = 501
  expect((await open(owner)).status).toBe(501)
})
