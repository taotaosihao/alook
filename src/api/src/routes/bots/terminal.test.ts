import { beforeEach, expect, it, vi } from "vitest"
import { createRouteRequester, makeApiEnv, makeHumanSession, makeMockDbServices, mockSharedDbQueries } from "../route-test-helpers"

vi.mock("../../services/db", () => makeMockDbServices())
const access = vi.hoisted(() => vi.fn())
vi.mock("../../services/permissions", async (original) => ({ ...await original<object>(), requireMessageSurfaceAccess: access }))
const q = vi.hoisted(() => ({
  session: { getSessionWithUserByToken: vi.fn() },
  communityMachine: { getMachineByIdForUser: vi.fn() },
  communityBot: { getBotOwnedBy: vi.fn() },
  communityAgentInbox: { resolveUnreadNoticeChannel: vi.fn() },
}))
vi.mock("@alook/shared/db", () => mockSharedDbQueries(q))

import { app } from "../../app"

const SECRET = "bots-terminal-test-secret"
const req = createRouteRequester(app, SECRET, { token: "tok_term" })
const wsFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
  const { requestId, channel } = JSON.parse(String(init?.body))
  return Response.json({ type: "machine:tunnel_res", requestId, status: 200, terminalPreview: { state: "live", screen: `$ ${channel}` } })
})
const post = (body: object = {}, headers?: Record<string, string>) => req.human("POST", "/api/community/bots/bot-1/terminal-preview", {
  env: makeApiEnv(SECRET, { wsFetch }), body: { ownerUserId: "owner-1", channelId: "ch-1", ...body }, headers,
})

beforeEach(() => {
  vi.clearAllMocks()
  q.session.getSessionWithUserByToken.mockResolvedValue(makeHumanSession({ sessionId: "s", userId: "owner-1", email: "owner@example.com" }))
  q.communityBot.getBotOwnedBy.mockResolvedValue({ id: "bot-1", machineId: "m-1" })
  q.communityMachine.getMachineByIdForUser.mockResolvedValue({ id: "m-1", status: "online" })
  q.communityAgentInbox.resolveUnreadNoticeChannel.mockResolvedValue("/team/dev")
  access.mockResolvedValue({ ok: true, value: {} })
})

it("asks the bot's computer for the terminal of this chat and does not keep the answer", async () => {
  const reply = await post()
  expect(reply.status).toBe(200)
  expect(reply.headers.get("cache-control")).toContain("no-store")
  await expect(reply.json()).resolves.toEqual({ state: "live", screen: "$ /team/dev" })
  expect(JSON.parse(String(wsFetch.mock.calls[0]![1]?.body))).toMatchObject({
    type: "machine:terminal_preview", machineId: "m-1", ownerUserId: "owner-1", botUserId: "bot-1", channel: "/team/dev",
  })
})

it("refuses other owners, unreadable chats and pages of other sites before asking", async () => {
  expect((await post({ ownerUserId: "someone" })).status).toBe(403)
  expect((await post({}, { "sec-fetch-site": "cross-site" })).status).toBe(403)
  expect((await post({ channelId: "" })).status).toBe(400)
  q.communityBot.getBotOwnedBy.mockResolvedValueOnce(null)
  expect((await post()).status).toBe(404)
  access.mockResolvedValueOnce({ ok: false, error: "forbidden", status: 403 })
  expect((await post()).status).toBe(404)
  q.communityMachine.getMachineByIdForUser.mockResolvedValueOnce({ id: "m-1", status: "offline" })
  expect((await post()).status).toBe(503)
  expect(wsFetch).not.toHaveBeenCalled()
})

it("tells an old computer from a failed read", async () => {
  wsFetch.mockResolvedValueOnce(Response.json({}, { status: 409 }))
  expect((await post()).status).toBe(409)
  wsFetch.mockResolvedValueOnce(Response.json({ type: "machine:tunnel_res", requestId: "other", status: 200, terminalPreview: { state: "idle" } }))
  expect((await post()).status).toBe(502)
})
