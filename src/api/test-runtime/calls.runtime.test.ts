/// <reference types="@cloudflare/vitest-plugin/types" />

import { env, exports } from "cloudflare:workers"
import { SHARED_NOTE_TAG } from "@alook/shared/community-note"
import { queries } from "@alook/shared/db"
import { afterEach, expect, it, vi } from "vitest"
import { callsRoutes } from "../src/routes/calls"
import { getPrimaryDb } from "../src/services/db"
import { projectMessageWireType } from "../src/services/member-dto"
import { recentOwnerChat } from "../src/services/owner-chat"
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
  const open = (session: typeof owner, phone?: object) => callsRoutes.fetch(new Request(`${origin}/session`, {
    method: "POST",
    headers: session.headers({ Origin: origin, "Content-Type": "application/json" }),
    body: JSON.stringify({ botUserId: botId, phone }),
  }), { ...runtimeEnv, WS_DO_WORKER: service })

  const bots = [{ id: botId, name: "Live Bot" }]
  const response = await open(owner)
  expect(response.status).toBe(201)
  const { id } = await response.json<{ id: string }>()
  expect(prepared).toEqual([{ path: `/calls/${id}/prepare`, body: { botName: "Live Bot", bots } }])
  expect((await open(other)).status).toBe(404)
  expect(prepared).toHaveLength(1)
  const phone = { goal: "Ask for the opening hours", facts: "" }
  expect((await open(owner, { ...phone, goal: " " })).status).toBe(400)
  expect((await open(owner, { ...phone, number: "+491234567" })).status).toBe(201)
  expect(prepared[1]!.body).toEqual({ botName: "Live Bot", phone })
  const note = { ownerUserId: owner.user.id, botUserId: botId, kind: "note" as const, state: "ready" as const, title: "共享记忆", content: "叫我小林" }
  await queries.communityNote.add(db, note)
  const kept = await queries.communityNote.add(db, { ...note, content: "在准备搬家", tags: [SHARED_NOTE_TAG] })
  await queries.communityNote.add(db, { ...note, ownerUserId: other.user.id, content: "别人的", tags: [SHARED_NOTE_TAG] })
  await open(owner)
  expect(prepared.at(-1)!.body).toEqual({ botName: "Live Bot", bots, memory: "在准备搬家" })
  await open(owner, phone)
  expect(prepared.at(-1)!.body).toEqual({ botName: "Live Bot", phone })
  await queries.communityNote.update(db, owner.user.id, kept.id, { archived: true })
  await open(owner)
  expect(prepared.at(-1)!.body).toEqual({ botName: "Live Bot", bots })

  // The bot of the call comes first, then the other bots that are switched on, but nobody else's.
  const another = async (session: typeof owner, name: string) => (await queries.communityBot.createBot(db, { ownerId: session.user.id, machineId: machine.machineId, name, runtime: "claude" })).botId
  const helper = await another(owner, "Another Bot")
  const asleep = await another(owner, "Sleeping Bot")
  await runtimeEnv.DB.prepare("UPDATE community_bot_binding SET is_active = 0 WHERE user_id = ?").bind(asleep).run()
  await queries.communityDefaultBot.set(db, owner.user.id, helper)
  await open(owner)
  expect(prepared.at(-1)!.body).toEqual({ botName: "Live Bot", bots: [...bots, { id: helper, name: "Another Bot", keeper: true }] })
  const chat = (session: typeof owner, botUserId: string) => callsRoutes.fetch(new Request(`${origin}/chat`, {
    method: "POST", headers: session.headers({ Origin: origin, "Content-Type": "application/json" }), body: JSON.stringify({ botUserId }),
  }), runtimeEnv)
  const { id: channelId } = await queries.communityDm.createOrGetDM(db, { userId1: owner.user.id, userId2: helper })
  expect(await (await chat(owner, helper)).json()).toEqual({ channelId })
  expect((await chat(other, helper)).status).toBe(404)
  status = 501
  expect((await open(owner)).status).toBe(501)
})

it("keeps a call record in the chat without waking the bot, and delivers it with the owner's next message", async () => {
  const owner = await createRuntimeHuman(runtimeEnv.DB, runtimeEnv.BETTER_AUTH_SECRET, { name: "Record Owner" })
  const other = await createRuntimeHuman(runtimeEnv.DB, runtimeEnv.BETTER_AUTH_SECRET, { name: "Record Other" })
  const db = getPrimaryDb(runtimeEnv.DB)
  const { tokenId } = await queries.communityMachine.createPairingToken(db, owner.user.id)
  const machine = await queries.communityMachineSession.transitionMachineSessionEpoch(db, { type: "rotate", tokenId, metadata: { hostname: "record-host", platform: "linux" } })
  const { botId } = await queries.communityBot.createBot(db, { ownerId: owner.user.id, machineId: machine.machineId, name: "Record Bot", runtime: "claude" })
  const channelId = (await queries.communityDm.createOrGetDM(db, { userId1: owner.user.id, userId2: botId })).id
  const unread = async () => (await queries.communityAgentInbox.listUnreadMessagesForAgent(db, botId, { max: 20 })).filter((message) => message.channelId === channelId)
  const before = await unread()
  const nonce = crypto.randomUUID()
  const record = (session: typeof owner) => callsRoutes.fetch(new Request(`${origin}/record`, {
    method: "POST",
    headers: session.headers({ Origin: origin, "Content-Type": "application/json" }),
    body: JSON.stringify({ botUserId: botId, language: "zh-CN", turns: [{ role: "user", text: "周三还是周四" }, { role: "assistant", text: "周四。" }], nonce }),
  }), runtimeEnv)

  expect((await record(other)).status).toBe(404)
  expect((await record(owner)).status).toBe(201)
  expect((await record(owner)).status).toBe(201)
  const [stored, earlier] = await queries.communityMessage.listMessages(db, { channelId, limit: 2 })
  expect(earlier?.type).not.toBe("call_record")
  expect(stored).toMatchObject({ type: "call_record", authorId: owner.user.id, content: expect.stringContaining("Record Bot：周四。") })
  expect(projectMessageWireType(stored?.type)).toEqual({ type: "system" })
  expect(await unread()).toEqual(before)
  expect(await queries.communityAgentInbox.hasDeliverableUnreadForAgentScope(db, botId, channelId, stored!.seq - 1)).toBe(false)

  await queries.communityMessage.createMessage(db, { channelId, authorId: owner.user.id, content: "那就发给张三" })
  expect((await unread()).slice(before.length).map(({ content }) => content)).toEqual([stored!.content, "那就发给张三"])
  const chat = await recentOwnerChat(db, owner.user.id, botId)
  expect(chat.lines.at(-2)).toContain("周四。")
  expect(chat.lines.at(-1)).toBe("Owner: 那就发给张三")
  expect(chat.ownerSeq).toBe(stored!.seq + 1)
})

it("lets the owner's bot look something up on its computer, and stores nothing", async () => {
  const owner = await createRuntimeHuman(runtimeEnv.DB, runtimeEnv.BETTER_AUTH_SECRET, { name: "Lookup Owner" })
  const other = await createRuntimeHuman(runtimeEnv.DB, runtimeEnv.BETTER_AUTH_SECRET, { name: "Lookup Other" })
  const db = getPrimaryDb(runtimeEnv.DB)
  const { tokenId } = await queries.communityMachine.createPairingToken(db, owner.user.id)
  const machine = await queries.communityMachineSession.transitionMachineSessionEpoch(db, { type: "rotate", tokenId, metadata: { hostname: "lookup-host", platform: "linux" } })
  const bot = async (name: string, runtime: string) => (await queries.communityBot.createBot(db, { ownerId: owner.user.id, machineId: machine.machineId, name, runtime })).botId
  const [able, unable] = [await bot("Able", "claude"), await bot("Unable", "gemini")]
  const frames: Record<string, unknown>[] = []
  let reply: { status: number; body: Record<string, unknown> } = { status: 200, body: { lookup: { state: "done", text: "周四三点后有空" } } }
  const service = {
    fetch: (url: string, init: RequestInit) => {
      if (url.includes("/rate-limit/")) return runtimeEnv.WS_DO_WORKER!.fetch(url, init)
      expect(new URL(url).pathname).toBe(`/community-machine/by-id/${machine.machineId}/tunnel`)
      const frame = JSON.parse(String(init.body)) as Record<string, unknown>
      frames.push(frame)
      return Promise.resolve(Response.json({ type: "machine:tunnel_res", requestId: frame.requestId, status: reply.status, ...reply.body }, { status: reply.status }))
    },
  }
  const callId = crypto.randomUUID()
  const look = (session: typeof owner, extra: object = {}) => callsRoutes.fetch(new Request(`${origin}/lookup`, {
    method: "POST",
    headers: session.headers({ Origin: origin, "Content-Type": "application/json" }),
    body: JSON.stringify({ botUserId: able, callId, language: "zh-CN", task: { goal: "问修车", facts: "" }, question: "周四有空吗", ...extra }),
  }), { ...runtimeEnv, WS_DO_WORKER: service })

  const found = await look(owner)
  expect(found.status).toBe(200)
  await expect(found.json()).resolves.toEqual({ text: "周四三点后有空" })
  expect(frames[0]).toMatchObject({ type: "machine:lookup", ownerUserId: owner.user.id, machineId: machine.machineId, botUserId: able, callId, question: "周四有空吗", chat: [] })
  expect((await look(other)).status).toBe(404)
  expect((await look(owner, { callId: "x" })).status).toBe(400)
  expect((await look(owner, { botUserId: unable })).status).toBe(409)
  expect(frames).toHaveLength(1)
  for (const [status, body, answered] of [[503, { error: "offline", code: "MACHINE_OFFLINE" }, 503], [409, { error: "old", code: "UPGRADE_REQUIRED" }, 409], [200, { lookup: { state: "unsupported", text: "" } }, 409], [200, { lookup: { state: "failed", text: "" } }, 504]] as const) {
    reply = { status, body }
    expect((await look(owner)).status).toBe(answered)
  }
})
