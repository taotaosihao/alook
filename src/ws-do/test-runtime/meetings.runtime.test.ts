/// <reference types="@cloudflare/vitest-plugin/types" />
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test"
import { env, exports } from "cloudflare:workers"
import { LOOKUP_CAPABILITY, MEETING_CAPABILITY } from "@alook/shared"
import type { MeetingBotState } from "@alook/shared/community-meeting"
import type { MeetingServerMessage } from "@alook/shared/community-meeting-live"
import { createDb, queries } from "@alook/shared/db"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

const runtimeEnv = env as unknown as Env & { MEETING_TRANSCRIBER_KEY_A?: string }
const worker = (exports as unknown as { default: { fetch(request: Request): Promise<Response> } }).default
const db = createDb(runtimeEnv.DB)
const realFetch = globalThis.fetch
const names = ["MEETING_TRANSCRIBERS", "MEETING_TRANSCRIBER_KEY_A"] as const
/** One second of sound. */
const second = () => new Uint8Array(32_000)

let services: { url: URL; socket: WebSocket; bytes: number }[] = []
const open: WebSocket[] = []

beforeEach(() => {
  services = []
  Object.assign(runtimeEnv, { MEETING_TRANSCRIBERS: JSON.stringify([{ id: "a", kind: "tencent-realtime", url: "wss://ears.test/asr/v2/1", model: "m" }, { id: "no-key", kind: "openai-audio", url: "https://ears.test/v1", model: "m" }]), MEETING_TRANSCRIBER_KEY_A: "id:secret" })
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.host !== "ears.test") return realFetch(input, init)
    const { 0: client, 1: socket } = new WebSocketPair()
    socket.binaryType = "arraybuffer"
    socket.accept()
    const service = { url, socket, bytes: 0 }
    services.push(service)
    socket.addEventListener("message", ({ data }) => {
      if (typeof data !== "string") service.bytes += (data as ArrayBuffer).byteLength
      else if (JSON.parse(data).type === "end") socket.send(JSON.stringify({ code: 0, final: 1 }))
    })
    socket.send(JSON.stringify({ code: 0, speaker_context_id: `ctx-${services.length}` }))
    return Promise.resolve(new Response(null, { status: 101, webSocket: client }))
  })
})
afterEach(() => {
  for (const socket of open.splice(0)) socket.close()
  vi.unstubAllGlobals()
  for (const name of names) delete runtimeEnv[name]
})

/** A computer with one bot. It answers each wake with `state`. */
async function computer(runtime = "claude", capabilities = [MEETING_CAPABILITY]) {
  const owner = await queries.user.createUser(db, { name: "Owner", email: `${crypto.randomUUID()}@runtime.test` })
  const { tokenId } = await queries.communityMachine.createPairingToken(db, owner.id)
  const metadata = { platform: "linux", hostname: "box", daemonVersion: "0.1.132", arch: "x64" }
  const paired = await queries.communityMachineSession.transitionMachineSessionEpoch(db, { type: "rotate", tokenId, metadata })
  const [name] = await queries.communityMachine.getActiveDoNamesForMachine(db, paired.machineId)
  const response = await runtimeEnv.WS_DO.get(runtimeEnv.WS_DO.idFromName(`community-machine:${name}`)).fetch("https://worker.test/", { headers: { Upgrade: "websocket", Authorization: `Bearer ${paired.credential}` } })
  const socket = response.webSocket!
  socket.accept()
  open.push(socket)
  const wakes: Record<string, unknown>[] = []
  const machine = { state: "listening" as MeetingBotState, wakes, ownerId: owner.id, machineId: paired.machineId, socket }
  socket.addEventListener("message", ({ data }) => {
    const frame = JSON.parse(String(data)) as Record<string, unknown>
    if (frame.type !== "machine:meeting") return
    wakes.push(frame)
    socket.send(JSON.stringify({ type: "machine:tunnel_res", status: 200, requestId: frame.requestId, meeting: { state: machine.state } }))
  })
  socket.send(JSON.stringify({ ...metadata, type: "ready", runtimeReport: [], capabilities: ["control-heartbeat-v1", ...capabilities] }))
  await expect.poll(async () => (await queries.communityMachine.getMachineByIdForUser(db, owner.id, paired.machineId))?.status).toBe("online")
  return { ...machine, machine, bot: await addBot(owner.id, paired.machineId, "Coder", runtime) }
}
async function addBot(ownerId: string, machineId: string, name: string, runtime = "claude") {
  return (await queries.communityBot.createBot(db, { ownerId, machineId, runtime, name } as Parameters<typeof queries.communityBot.createBot>[1])).botId
}
async function startMeeting(ownerUserId: string, botUserId: string) {
  const meeting = await queries.communityMeeting.create(db, { ownerUserId, botUserId, title: "", projectPath: "/work", language: "zh", transcriberId: "a" })
  return { meeting, key: await prepare(meeting.id, ownerUserId) }
}
const post = (id: string, action: string, body: unknown = {}) => worker.fetch(new Request(`https://ws.test/meetings/${id}/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }))
async function prepare(id: string, ownerUserId: string) {
  const response = await post(id, "prepare", { meetingId: id, ownerUserId, transcriberId: "a", language: "zh", terms: [] })
  expect(response.status).toBe(200)
  return (await response.json<{ key: string }>()).key
}
async function join(id: string, key: string) {
  const response = await worker.fetch(new Request(`https://ws.test/api/ws/meeting?id=${id}&key=${key}`, { headers: { Upgrade: "websocket" } }))
  if (response.status !== 101) return { status: response.status, socket: null as never, got: [] }
  const socket = response.webSocket!
  const got: MeetingServerMessage[] = []
  socket.accept()
  open.push(socket)
  socket.addEventListener("message", ({ data }) => { got.push(JSON.parse(String(data)) as MeetingServerMessage) })
  return { status: 101, socket, got }
}
const object = (id: string) => runtimeEnv.MEETING_DO.get(runtimeEnv.MEETING_DO.idFromName(id))
const sees = (got: unknown[], wanted: Record<string, unknown>) => vi.waitFor(() => { expect(got).toContainEqual(expect.objectContaining(wanted)) }, 5_000)
const service = (count: number) => vi.waitFor(() => { if (services.length < count) throw new Error(`service ${count} was not reached`); return services[count - 1]! }, 5_000)
/** The service's connection belongs to the meeting's object, so it is used from there. */
const hears = (id: string, from: { socket: WebSocket }, sentence: number, text: string, final: boolean, startMs: number, speaker = 1) => runInDurableObject(object(id), () => {
  from.socket.send(JSON.stringify({ code: 0, sentences: { sentence_list: [{ sentence_id: sentence, speaker_id: speaker, sentence: text, sentence_type: final ? 1 : 0, start_time: startMs, end_time: startMs + 900 }] } }))
})
const saved = async (id: string) => (await queries.communityMeeting.lines(db, id, 0)).lines
const said = async (id: string) => (await saved(id)).map(({ kind, text }) => kind === "speech" ? text : kind)

it("turns sound into saved lines and wakes the bot in charge", async () => {
  const { bot, ownerId, wakes } = await computer()
  const { meeting, key } = await startMeeting(ownerId, bot)
  const phone = await join(meeting.id, key)
  const screen = await join(meeting.id, key)
  phone.socket.send(JSON.stringify({ type: "record" }))
  await sees(phone.got, { type: "ready", ms: 0 })
  await sees(phone.got, { type: "bot", state: "listening" })
  phone.socket.send(second())
  // Only the recorder is heard.
  screen.socket.send(second())
  const ears = await service(1)
  await vi.waitFor(() => { expect(ears.bytes).toBeGreaterThan(0) })

  await hears(meeting.id, ears, 1, "自动", false, 0)
  await sees(screen.got, { type: "words", text: "自动", speaker: "1" })
  expect(await saved(meeting.id)).toEqual([])
  await hears(meeting.id, ears, 1, "自动取料", true, 0)
  await sees(screen.got, { type: "changed" })
  expect(await saved(meeting.id)).toMatchObject([{ kind: "speech", text: "自动取料", speaker: "1", startMs: 0, endMs: 900 }])
  expect(ears.bytes).toBe(32_000)

  await runDurableObjectAlarm(object(meeting.id))
  await vi.waitFor(() => { expect(wakes.length).toBeGreaterThan(1) })
  expect(wakes.at(-1)).toMatchObject({ meetingId: meeting.id, botUserId: bot, projectPath: "/work" })
})

it("goes on at the same place when the phone or the object comes back", async () => {
  const { bot, ownerId } = await computer()
  const { meeting, key } = await startMeeting(ownerId, bot)
  const phone = await join(meeting.id, key)
  phone.socket.send(JSON.stringify({ type: "record" }))
  await sees(phone.got, { type: "ready", ms: 0 })
  for (let index = 0; index < 3; index++) phone.socket.send(second())
  const ears = await service(1)
  await vi.waitFor(() => { expect(ears.bytes).toBe(96_000) })
  await hears(meeting.id, ears, 1, "第一句", true, 500)
  await vi.waitFor(async () => { expect(await said(meeting.id)).toEqual(["第一句"]) })
  phone.socket.close()

  const back = await join(meeting.id, key)
  back.socket.send(JSON.stringify({ type: "record" }))
  await sees(back.got, { type: "ready", ms: 3_000 })
  expect(services).toHaveLength(1)
  back.socket.send(JSON.stringify({ type: "skip", ms: 10_000 }))
  await vi.waitFor(async () => { expect(await saved(meeting.id)).toMatchObject([{ kind: "speech" }, { kind: "gap", startMs: 3_000, endMs: 10_000 }]) })

  // Paused on purpose: all words arrive first, and the voices keep their numbers.
  back.socket.send(JSON.stringify({ type: "stop" }))
  await vi.waitFor(() => runInDurableObject(object(meeting.id), async (_object, state) => {
    expect(await state.storage.get("position")).toMatchObject({ clockMs: 10_000, resume: "ctx-1" })
  }), 5_000)
  const stateOf = async () => (await queries.communityMeeting.get(db, ownerId, meeting.id))?.state
  await vi.waitFor(async () => { expect(await stateOf()).toBe("paused") })
  const again = await join(meeting.id, key)
  again.socket.send(JSON.stringify({ type: "record" }))
  await sees(again.got, { type: "ready", ms: 10_000 })
  await vi.waitFor(async () => { expect(await stateOf()).toBe("recording") })
  const second_ = await service(2)
  expect(second_.url.searchParams.get("speaker_context_id")).toBe("ctx-1")
  // The first sentence of a new connection has the same number as an old one, and is still a new line.
  await hears(meeting.id, second_, 1, "第二句", true, 200, 1)
  await vi.waitFor(async () => { expect((await saved(meeting.id)).at(-1)).toMatchObject({ text: "第二句", speaker: "1", startMs: 10_200 }) })
})

it("lets one device record at a time, and nobody without a key", async () => {
  const { bot, ownerId } = await computer()
  const { meeting, key } = await startMeeting(ownerId, bot)
  expect((await join(meeting.id, "wrong")).status).toBe(404)
  expect((await join("meet_not-existing", key)).status).toBe(404)
  const first = await join(meeting.id, key)
  first.socket.send(JSON.stringify({ type: "record" }))
  await sees(first.got, { type: "ready" })
  const other = await join(meeting.id, await prepare(meeting.id, ownerId))
  other.socket.send(JSON.stringify({ type: "record" }))
  await sees(other.got, { type: "ready" })
  await sees(first.got, { type: "over", reason: "replaced" })
})

it("ends after the last words and never records again", async () => {
  const { bot, ownerId, wakes } = await computer()
  const { meeting, key } = await startMeeting(ownerId, bot)
  const phone = await join(meeting.id, key)
  phone.socket.send(JSON.stringify({ type: "record" }))
  await sees(phone.got, { type: "ready" })
  const ears = await service(1)
  await runInDurableObject(object(meeting.id), () => {
    ears.socket.addEventListener("message", ({ data }) => {
      if (typeof data === "string") ears.socket.send(JSON.stringify({ code: 0, sentences: { sentence_list: [{ sentence_id: 5, speaker_id: 2, sentence: "最后一句", sentence_type: 1, start_time: 0, end_time: 900 }] } }))
    })
  })
  // The last sentence may come before or after the service says it is done, so only its place is checked.
  await hears(meeting.id, ears, 4, "倒数第二句", true, 0)
  expect((await post(meeting.id, "ended")).status).toBe(200)
  await sees(phone.got, { type: "over", reason: "ended" })
  const texts = await said(meeting.id)
  expect(texts[0]).toBe("倒数第二句")
  expect(texts.at(-1)).toBe("ended")
  await runDurableObjectAlarm(object(meeting.id))
  await vi.waitFor(() => { expect(wakes.length).toBeGreaterThan(0) })
  phone.socket.send(JSON.stringify({ type: "record" }))
  await vi.waitFor(() => { expect(phone.got.filter(({ type }) => type === "over")).toHaveLength(2) })
  expect(services).toHaveLength(1)
})

it("says why a bot does not listen, and does not let the bot in charge wait for another one", async () => {
  const { bot, ownerId, machineId, machine, wakes } = await computer()
  const helper = await addBot(ownerId, machineId, "Helper", "gemini")
  const { meeting, key } = await startMeeting(ownerId, bot)
  machine.state = "no_project"
  const screen = await join(meeting.id, key)
  await queries.communityMeeting.addLine(db, meeting.id, { kind: "question", sourceId: "q", text: "怎么办" })
  await post(meeting.id, "changed")
  await runDurableObjectAlarm(object(meeting.id))
  await sees(screen.got, { type: "bot", state: "no_project" })

  machine.state = "listening"
  await queries.communityMeeting.saveReply(db, meeting, { botUserId: bot, upTo: 1, notes: [], lines: [{ kind: "help", sourceId: "h", botUserId: helper, text: "查固件" }] })
  const before = wakes.length
  await post(meeting.id, "changed")
  await runDurableObjectAlarm(object(meeting.id))
  await vi.waitFor(async () => { expect((await saved(meeting.id)).at(-1)).toMatchObject({ kind: "helped", toSeq: 2, botId: helper, text: "（这个 Bot 现在不能参加会议。）" }) })
  // The answer is news for the bot in charge.
  await runDurableObjectAlarm(object(meeting.id))
  await vi.waitFor(() => { expect(wakes.length).toBeGreaterThan(before) })
  expect(wakes.at(-1)).toMatchObject({ botUserId: bot })
})

it("reports a computer that is too old or gone", async () => {
  const old = await computer("claude", [])
  const { meeting, key } = await startMeeting(old.ownerId, old.bot)
  const screen = await join(meeting.id, key)
  await queries.communityMeeting.addLine(db, meeting.id, { kind: "question", sourceId: "q", text: "在吗" })
  await post(meeting.id, "changed")
  await runDurableObjectAlarm(object(meeting.id))
  await sees(screen.got, { type: "bot", state: "outdated" })
  old.socket.close()
  await vi.waitFor(async () => {
    await runDurableObjectAlarm(object(meeting.id))
    expect(screen.got).toContainEqual({ type: "bot", state: "away" })
  }, 5_000)
})

it("lists only services that can be used, without their keys", async () => {
  const response = await worker.fetch(new Request("https://ws.test/meetings/setup"))
  expect(await response.json()).toEqual({ transcribers: [{ id: "a", model: "m", host: "ears.test", live: true, speakers: true }] })
  delete runtimeEnv.MEETING_TRANSCRIBER_KEY_A
  const { bot, ownerId } = await computer()
  const meeting = await queries.communityMeeting.create(db, { ownerUserId: ownerId, botUserId: bot, title: "", projectPath: "", language: "zh", transcriberId: "a" })
  expect((await post(meeting.id, "prepare", { meetingId: meeting.id, ownerUserId: ownerId, transcriberId: "a", language: "zh", terms: [] })).status).toBe(501)
})

it("passes a lookup for a call to the bot's computer, and waits for its answer", async () => {
  const { bot, machineId, ownerId, socket } = await computer("claude", [LOOKUP_CAPABILITY])
  socket.addEventListener("message", ({ data }) => {
    const frame = JSON.parse(String(data)) as { type: string; requestId: string; question: string }
    if (frame.type === "machine:lookup") socket.send(JSON.stringify({ type: "machine:tunnel_res", status: 200, requestId: frame.requestId, lookup: { state: "done", text: `${frame.question} 有` } }))
  })
  const ask = (extra: object = {}) => worker.fetch(new Request(`https://ws.test/community-machine/by-id/${machineId}/tunnel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    type: "machine:lookup", requestId: crypto.randomUUID(), machineId, ownerUserId: ownerId, botUserId: bot, callId: crypto.randomUUID(), language: "zh-CN", task: { goal: "问修车", facts: "" }, question: "周四有空吗", chat: [], ...extra,
  }) }))
  await expect((await ask()).json()).resolves.toMatchObject({ lookup: { state: "done", text: "周四有空吗 有" } })
  expect((await ask({ ownerUserId: "somebody" })).status).toBe(403)
  const old = await computer("claude", [MEETING_CAPABILITY])
  const refused = await worker.fetch(new Request(`https://ws.test/community-machine/by-id/${old.machineId}/tunnel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    type: "machine:lookup", requestId: crypto.randomUUID(), machineId: old.machineId, ownerUserId: old.ownerId, botUserId: old.bot, callId: crypto.randomUUID(), language: "zh-CN", task: { goal: "问修车", facts: "" }, question: "周四有空吗", chat: [],
  }) }))
  expect(refused.status).toBe(409)
})
