/// <reference types="@cloudflare/vitest-plugin/types" />

import { env, exports } from "cloudflare:workers"
import type { MeetingDetail, MeetingLinePage, MeetingWork } from "@alook/shared"
import { queries } from "@alook/shared/db"
import { beforeEach, expect, it } from "vitest"
import { app } from "../src/app"
import { getPrimaryDb } from "../src/services/db"
import type { ApiEnv } from "../src/types"
import { createRuntimeHuman, getRuntimeWorker } from "./helpers"

const runtimeEnv = env as unknown as ApiEnv & { BETTER_AUTH_SECRET: string }
const origin = "https://alook.ai"
const db = getPrimaryDb(runtimeEnv.DB)
const base = "/api/community/meetings"
type Human = Awaited<ReturnType<typeof createRuntimeHuman>>
type Caller = (path: string, method?: string, body?: unknown, key?: string) => Promise<Response>

let asked: { path: string; body: unknown }[] = []
let down = false
const transcribers = [{ id: "a", model: "m", host: "ears.test", live: true, speakers: true }, { id: "b", model: "n", host: "ears.test", live: false, speakers: false }]
/** Stands in for the live service only. Everything else is real. */
const liveService = {
  fetch: (url: string, init: RequestInit) => {
    const { pathname } = new URL(url)
    if (!pathname.startsWith("/meetings/")) return runtimeEnv.WS_DO_WORKER!.fetch(url, init)
    if (down) return Promise.resolve(new Response(null, { status: 503 }))
    asked.push({ path: pathname, body: init.body ? JSON.parse(String(init.body)) : undefined })
    return Promise.resolve(Response.json(pathname === "/meetings/setup" ? { transcribers } : pathname.endsWith("/prepare") ? { key: "k" } : { ok: true }))
  },
}
const send = async (path: string, init: RequestInit) => app.fetch(new Request(`${origin}${base}${path}`, init), { ...runtimeEnv, WS_DO_WORKER: liveService } as ApiEnv)
const as = (human: Human): Caller => (path, method = "GET", body, key) => send(path, {
  method, headers: human.headers({ Origin: origin, "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) }), ...(body === undefined ? {} : { body: JSON.stringify(body) }),
})

async function setting() {
  const human = await createRuntimeHuman(runtimeEnv.DB, runtimeEnv.BETTER_AUTH_SECRET, { name: "Meeting Owner" })
  const { tokenId } = await queries.communityMachine.createPairingToken(db, human.user.id)
  const machine = await queries.communityMachineSession.transitionMachineSessionEpoch(db, { type: "rotate", tokenId, metadata: { hostname: "meeting-host", platform: "linux" } })
  const addBot = async (name: string, runtime = "claude") => {
    const { botId } = await queries.communityBot.createBot(db, { ownerId: human.user.id, machineId: machine.machineId, name, runtime })
    const enrolled = await getRuntimeWorker(exports).fetch(new Request(`${origin}/api/community/daemon/enroll-agent`, {
      method: "POST", headers: { Authorization: `Bearer ${machine.credential}`, "Content-Type": "application/json" }, body: JSON.stringify({ agentId: botId }),
    }))
    const { runnerKey } = await enrolled.json<{ runnerKey: string }>()
    const call: Caller = (path, method = "POST", body) => send(path, { method, headers: { Authorization: `Bearer ${runnerKey}`, "x-agent-id": botId, "x-client": "daemon", "Content-Type": "application/json" }, body: JSON.stringify(body) })
    return { botId, call, work: async (id: string, fresh = false) => (await call(`/${id}/work`, "POST", { fresh })).json<MeetingWork>() }
  }
  const lead = await addBot("Coder")
  const owner = as(human)
  const start = async (extra: object = {}) => {
    const response = await owner("", "POST", { botId: lead.botId, projectPath: "/work", consent: true, ...extra }, crypto.randomUUID())
    expect(response.status).toBe(201)
    return (await response.json<{ meeting: MeetingDetail }>()).meeting
  }
  return { human, owner, lead, addBot, start }
}
const say = (id: string, text: string) => queries.communityMeeting.addLine(db, id, { kind: "speech", sourceId: crypto.randomUUID(), speaker: "1", text, startMs: 0, endMs: 900 })
const linesOf = async (owner: Caller, id: string) => (await (await owner(`/${id}/lines`)).json<MeetingLinePage>()).lines
const notes = [{ key: "pick", kind: "proposal", text: "新设备自动取料", basis: [{ where: "api.md:3", quote: "done" }] }]

beforeEach(() => { asked = []; down = false })

it("starts only with consent, an own bot that can take part and a service that is set up", async () => {
  const { owner, lead, addBot, start } = await setting()
  const stranger = as(await createRuntimeHuman(runtimeEnv.DB, runtimeEnv.BETTER_AUTH_SECRET, { name: "Stranger" }))
  const body = { botId: lead.botId, consent: true }
  expect((await owner("", "POST", { botId: lead.botId })).status).toBe(400)
  expect((await owner("", "POST", { ...body, consent: false })).status).toBe(400)
  expect((await stranger("", "POST", body)).status).toBe(404)
  expect((await owner("", "POST", { ...body, transcriberId: "c" })).status).toBe(501)
  expect((await owner("", "POST", { ...body, botId: (await addBot("Old", "gemini")).botId })).status).toBe(409)
  down = true
  expect((await owner("", "POST", body)).status).toBe(503)
  down = false
  expect(await start({ transcriberId: "b" })).toMatchObject({ state: "recording", transcriberId: "b", projectPath: "/work", consentAt: expect.any(String) })

  const key = crypto.randomUUID()
  const [first, again] = [await owner("", "POST", body, key), await owner("", "POST", body, key)]
  expect((await first.json<{ meeting: MeetingDetail }>()).meeting.id).toBe((await again.json<{ meeting: MeetingDetail }>()).meeting.id)
})

it("is visible to its owner only", async () => {
  const { lead, start } = await setting()
  const { id } = await start()
  await say(id, "一")
  const other = await setting()
  for (const [path, method, body] of [
    [`/${id}`, "GET"], [`/${id}/lines`, "GET"], [`/${id}`, "PATCH", { ended: true }], [`/${id}`, "DELETE"], [`/${id}/connect`, "POST", {}],
    [`/${id}/questions`, "POST", { text: "x" }], [`/${id}/lines/1`, "PATCH", { text: "x" }], [`/${id}/notes/a/confirm`, "POST", { version: 1 }], [`/${id}/notes/a/hand-off`, "POST", { version: 1 }],
  ] as const) expect([path, (await other.owner(path, method, body)).status]).toEqual([path, 404])
  expect((await other.lead.call(`/${id}/work`, "POST", { fresh: true })).status).toBe(404)
  expect((await other.lead.call(`/${id}/report`, "POST", { role: "helper", to: 1, text: "x" })).status).toBe(404)
  // The bot itself works through its two routes and has no others.
  expect((await lead.call(`/${id}/questions`, "POST", { text: "x" })).ok).toBe(false)
  expect((await queries.communityMeeting.lines(db, id, 0)).lines).toHaveLength(1)
  expect((await other.owner(`/${id}/work`, "POST", { fresh: true })).status).toBe(403)
})

it("hands the bot what is new, takes its reply and tells everybody", async () => {
  const { human, owner, lead, start, addBot } = await setting()
  const { id } = await start({ title: "周会" })
  expect(await lead.work(id, true)).toEqual({ role: "none", over: false })
  await addBot("Firmware")
  await addBot("Old", "gemini")
  const { id: channelId } = await queries.communityDm.createOrGetDM(db, { userId1: human.user.id, userId2: lead.botId })
  await queries.communityMessage.createMessage(db, { channelId, authorId: human.user.id, content: "接口在 api.md" })
  await say(id, "加工完自动取料")
  expect((await owner(`/${id}/questions`, "POST", { text: "老设备怎么办" }, "q1")).status).toBe(201)
  expect((await owner(`/${id}/questions`, "POST", { text: "老设备怎么办" }, "q1")).status).toBe(201)

  const work = await lead.work(id, true)
  expect(work).toMatchObject({ role: "lead", upTo: 2, meeting: { title: "周会", projectPath: "/work", ended: false }, lines: [{ kind: "speech", text: "加工完自动取料" }, { kind: "question", seq: 2 }], start: { notes: [], bots: [{ handle: expect.stringMatching(/^@Firmware#/) }] } })
  expect(work.role === "lead" && work.start!.chat.at(-1)).toBe("Owner: 接口在 api.md")

  const reply = { role: "lead", upTo: 2, reply: { notes, answers: [{ to: 2, text: "先人工确认" }], help: [{ bot: "@firmware", question: "有没有完成信号" }, { bot: "Old", question: "?" }] } }
  expect((await lead.call(`/${id}/report`, "POST", { ...reply, reply: { answers: [] } })).status).toBe(400)
  asked = []
  expect((await lead.call(`/${id}/report`, "POST", reply)).status).toBe(200)
  expect(asked).toEqual([{ path: `/meetings/${id}/changed`, body: {} }])
  expect((await linesOf(owner, id)).slice(2)).toMatchObject([
    { kind: "answer", toSeq: 2, text: "先人工确认" }, { kind: "help", text: "有没有完成信号" }, { kind: "helped", text: expect.stringMatching(/没找到能参加会议的 Bot「Old」.*@Firmware#/) },
  ])
  // Its own words are not news, the failed request for help is.
  expect(await lead.work(id)).toMatchObject({ role: "lead", lines: [{ kind: "helped" }] })
  expect((await (await owner(`/${id}`)).json<{ meeting: MeetingDetail }>()).meeting.notes).toMatchObject([{ key: "pick", version: 1, author: "bot" }])
})

it("lets another bot answer once, and only the one that was asked", async () => {
  const { owner, lead, start, addBot } = await setting()
  const helper = await addBot("Firmware")
  const { id } = await start()
  expect(await helper.work(id)).toEqual({ role: "none", over: true })
  await say(id, "一")
  await lead.call(`/${id}/report`, "POST", { role: "lead", upTo: 1, reply: { notes: "无", help: [{ bot: "Firmware", question: "有没有信号" }] } })
  const work = await helper.work(id)
  expect(work).toMatchObject({ role: "helper", seq: 2, question: "有没有信号" })
  expect(JSON.stringify(work)).not.toContain('"一"')
  expect((await lead.call(`/${id}/report`, "POST", { role: "helper", to: 2, text: "冒充" })).status).toBe(409)
  expect((await helper.call(`/${id}/report`, "POST", { role: "helper", to: 2, text: "有，见 main.c" })).status).toBe(200)
  expect((await helper.call(`/${id}/report`, "POST", { role: "helper", to: 2, text: "再答一次" })).status).toBe(409)
  expect(await lead.work(id)).toMatchObject({ role: "lead", lines: [{ kind: "helped", toSeq: 2, text: "有，见 main.c" }] })
  expect((await linesOf(owner, id)).filter(({ kind }) => kind === "helped")).toHaveLength(1)
})

it("lets the owner change the bot, correct words, decide and hand the work over", async () => {
  const { human, owner, lead, start, addBot } = await setting()
  const second = await addBot("Second", "codex-cli")
  const { id } = await start()
  await say(id, "自动取聊")
  expect((await owner(`/${id}/lines/1`, "PATCH", { text: "自动取料", speaker: "2" })).status).toBe(200)
  await lead.call(`/${id}/report`, "POST", { role: "lead", upTo: 2, reply: { notes } })

  expect((await owner(`/${id}/notes/pick/confirm`, "POST", { version: 2 })).status).toBe(409)
  expect((await owner(`/${id}/notes/none/confirm`, "POST", { version: 1 })).status).toBe(404)
  const messages = async () => {
    const { id: channelId } = await queries.communityDm.createOrGetDM(db, { userId1: human.user.id, userId2: second.botId })
    return queries.communityMessage.listMessages(db, { channelId, limit: 10 })
  }
  expect((await owner(`/${id}/notes/pick/confirm`, "POST", { version: 1, text: "新设备自动，老设备人工" })).status).toBe(200)
  const quiet = (await messages()).length

  expect((await owner(`/${id}`, "PATCH", { botId: second.botId, speakers: { 2: "老张" } })).status).toBe(200)
  expect((await lead.call(`/${id}/report`, "POST", { role: "lead", upTo: 9, reply: { notes: "无" } })).status).toBe(409)
  expect(await second.work(id, true)).toMatchObject({ role: "lead", meeting: { speakers: { 2: "老张" } }, lines: [{ text: "自动取料", edited: true, speaker: "2" }, { kind: "confirmed" }], start: { notes: [{ version: 1 }, { version: 2, author: "owner" }] } })

  // A decision starts nothing. Only the separate step sends the bot a message, and only once.
  expect((await messages()).length).toBe(quiet)
  for (const _ of [1, 2]) expect((await owner(`/${id}/notes/pick/hand-off`, "POST", { version: 2 })).status).toBe(201)
  const sent = await messages()
  expect(sent.length).toBe(quiet + 1)
  expect(sent[0]).toMatchObject({ authorId: human.user.id, content: expect.stringMatching(/新设备自动，老设备人工[\s\S]*\/work[\s\S]*api\.md:3/) })
})

it("keeps what the meeting showed for the owner and the bot in charge, and removes it with the meeting", async () => {
  const { human, owner, lead, addBot, start } = await setting()
  const other = await addBot("Firmware")
  const { id } = await start()
  const show = (bytes: number[], at = "2000") => send(`/${id}/pictures?at=${at}`, { method: "POST", headers: human.headers({ Origin: origin, "Content-Type": "image/jpeg" }), body: new Uint8Array(bytes) })
  const jpeg = [0xff, 0xd8, 0xff, 1, 2]
  expect((await show([0x89, 0x50, 0x4e])).status).toBe(400)
  expect((await show(jpeg, "-1")).status).toBe(400)
  expect((await show(jpeg)).status).toBe(201)
  expect(await linesOf(owner, id)).toMatchObject([{ kind: "picture", seq: 1, startMs: 2_000 }])
  // A slide without a word is no reason to wake the bot.
  expect(await lead.work(id)).toMatchObject({ role: "none" })
  expect(await queries.communityMeeting.waitingBots(db, id)).toMatchObject({ bots: [] })
  await say(id, "看这一页")
  expect(await lead.work(id, true)).toMatchObject({ role: "lead", lines: [{ kind: "picture" }, { kind: "speech" }] })

  // An image in the page cannot send any headers of its own.
  const seen = await send(`/${id}/pictures/1`, { headers: { Cookie: human.headers().Cookie } })
  expect([seen.status, seen.headers.get("content-type"), [...new Uint8Array(await seen.arrayBuffer())]]).toEqual([200, "image/jpeg", jpeg])
  const looked = await lead.call(`/${id}/pictures/1`, "GET")
  expect(looked.status).toBe(200)
  await looked.body?.cancel()
  const stranger = as(await createRuntimeHuman(runtimeEnv.DB, runtimeEnv.BETTER_AUTH_SECRET, { name: "Stranger" }))
  for (const response of [await stranger(`/${id}/pictures/1`), await other.call(`/${id}/pictures/1`, "GET"), await owner(`/${id}/pictures/2`)]) expect(response.status).toBe(404)

  expect((await owner(`/${id}`, "PATCH", { ended: true })).status).toBe(200)
  expect((await show(jpeg)).status).toBe(409)
  const prefix = `meetings/${human.user.id}/${id}/`
  expect((await runtimeEnv.COMMUNITY_MEDIA.list({ prefix })).objects).toHaveLength(1)
  expect((await owner(`/${id}`, "DELETE")).status).toBe(200)
  expect((await runtimeEnv.COMMUNITY_MEDIA.list({ prefix })).objects).toEqual([])
})

it("connects, ends once and is gone after it was deleted", async () => {
  const { owner, lead, start } = await setting()
  const { id } = await start({ title: "周会" })
  expect(await (await owner(`/${id}/connect`, "POST", {})).json()).toEqual({ key: "k" })
  expect(asked.at(-1)).toMatchObject({ path: `/meetings/${id}/prepare`, body: { meetingId: id, transcriberId: "a", language: "zh", terms: ["Coder", "周会"] } })
  await say(id, "一")
  down = true
  expect((await owner(`/${id}`, "PATCH", { ended: true })).status).toBe(200)
  // The live service was not there, so the end is written here.
  expect((await linesOf(owner, id)).at(-1)).toMatchObject({ kind: "ended" })
  down = false
  expect((await owner(`/${id}`, "PATCH", { ended: true })).status).toBe(409)
  expect(await lead.work(id, true)).toMatchObject({ role: "lead", meeting: { ended: true } })
  await lead.call(`/${id}/report`, "POST", { role: "lead", upTo: 2, reply: { notes: "无" } })
  expect(await lead.work(id)).toEqual({ role: "none", over: true })

  expect((await (await owner("")).json<{ meetings: unknown[] }>()).meetings).toMatchObject([{ id, state: "ended", title: "周会" }])
  expect((await owner(`/${id}`, "DELETE")).status).toBe(200)
  expect(asked.at(-1)?.path).toBe(`/meetings/${id}/removed`)
  expect((await owner(`/${id}`)).status).toBe(404)
})
