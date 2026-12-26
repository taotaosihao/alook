import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  createRouteRequester,
  makeApiEnv,
  makeExecutionCtx,
  makeHumanSession,
  makeMockDbServices,
  mockSharedDbQueries,
} from "../route-test-helpers"

const SECRET = "cloud-env-test-secret"

const m = vi.hoisted(() => ({
  getSessionWithUserByToken: vi.fn(),
  getMachineByIdForUser: vi.fn(),
  getCloudEnvForOwner: vi.fn(),
  upsertCloudEnvForOwner: vi.fn(),
  deleteCloudEnvForOwner: vi.fn(),
  markManualCloudEnvWake: vi.fn(),
  wakeOrStartInstaboxSandbox: vi.fn(),
  suspendInstaboxSandbox: vi.fn(),
}))

vi.mock("../../services/db", () => makeMockDbServices())

vi.mock("@alook/shared", async (original) => {
  const actual = await original<typeof import("@alook/shared")>()
  return {
    ...actual,
    wakeOrStartInstaboxSandbox: m.wakeOrStartInstaboxSandbox,
    suspendInstaboxSandbox: m.suspendInstaboxSandbox,
  }
})

vi.mock("@alook/shared/db", () =>
  mockSharedDbQueries({
    session: { getSessionWithUserByToken: m.getSessionWithUserByToken },
    communityMachine: { getMachineByIdForUser: m.getMachineByIdForUser },
    communityMachineCloudEnv: {
      getCloudEnvForOwner: m.getCloudEnvForOwner,
      upsertCloudEnvForOwner: m.upsertCloudEnvForOwner,
      deleteCloudEnvForOwner: m.deleteCloudEnvForOwner,
      markManualCloudEnvWake: m.markManualCloudEnvWake,
    },
  }),
)

import { app } from "../../app"

describe("machine cloud-env routes", () => {
  const req = createRouteRequester(app, SECRET)

  beforeEach(() => {
    vi.clearAllMocks()
    m.getSessionWithUserByToken.mockResolvedValue(makeHumanSession({ userId: "owner-1" }))
  })

  it("rejects unauthenticated requests", async () => {
    m.getSessionWithUserByToken.mockResolvedValueOnce(null)
    const res = await req.human("POST", "/api/community/machines/m-1/cloud-env/wake", {
      execCtx: makeExecutionCtx().ctx,
    })
    expect(res.status).toBe(401)
  })

  it("saves and deletes a cloud env binding for an owned machine", async () => {
    m.getMachineByIdForUser.mockResolvedValue({
      id: "m-1",
      userId: "owner-1",
      hostname: "default",
      displayName: "default",
      platform: "linux",
      arch: "x64",
      osRelease: "6.8",
      daemonVersion: "0.1.142",
      lastSeenAt: "2026-12-25T00:00:00.000Z",
      status: "online",
      availableRuntimes: [],
      createdAt: "2026-12-25T00:00:00.000Z",
      updatedAt: "2026-12-25T00:00:00.000Z",
    })
    m.upsertCloudEnvForOwner.mockResolvedValue({
      provider: "instabox",
      externalId: "m_box1",
      externalName: "default",
      apiBaseUrl: "https://api.instabox.sh",
      onDemandWake: true,
      lastWakeRequestedAtMs: null,
    })

    const putRes = await req.human("PUT", "/api/community/machines/m-1/cloud-env", {
      body: {
        provider: "instabox",
        externalId: "m_box1",
        externalName: "default",
        onDemandWake: true,
      },
      execCtx: makeExecutionCtx().ctx,
    })
    expect(putRes.status).toBe(200)
    expect(await putRes.json()).toEqual({
      cloudEnv: {
        provider: "instabox",
        externalId: "m_box1",
        externalName: "default",
        apiBaseUrl: "https://api.instabox.sh",
        onDemandWake: true,
        lastWakeRequestedAtMs: null,
      },
    })

    m.deleteCloudEnvForOwner.mockResolvedValue(true)
    const delRes = await req.human("DELETE", "/api/community/machines/m-1/cloud-env", {
      execCtx: makeExecutionCtx().ctx,
    })
    expect(delRes.status).toBe(200)
    expect(await delRes.json()).toEqual({ removed: true })
  })

  it("returns 404 when saving cloud env on an unowned machine", async () => {
    m.getMachineByIdForUser.mockResolvedValue(null)
    const res = await req.human("PUT", "/api/community/machines/m-other/cloud-env", {
      body: { provider: "instabox", externalId: "m_box1" },
      execCtx: makeExecutionCtx().ctx,
    })
    expect(res.status).toBe(404)
  })

  it("returns 503 when INSTABOX_API_KEY is missing on wake", async () => {
    m.getCloudEnvForOwner.mockResolvedValue({
      machineId: "m-1",
      ownerUserId: "owner-1",
      provider: "instabox",
      externalId: "m_box1",
      externalName: "default",
      apiBaseUrl: "https://api.instabox.sh",
      onDemandWake: true,
    })
    const res = await req.human("POST", "/api/community/machines/m-1/cloud-env/wake", {
      execCtx: makeExecutionCtx().ctx,
    })
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({
      error: {
        message: "Instabox API key is not configured on this server.",
      },
    })
  })

  it("wakes and suspends a linked sandbox when INSTABOX_API_KEY is configured", async () => {
    m.getCloudEnvForOwner.mockResolvedValue({
      machineId: "m-1",
      ownerUserId: "owner-1",
      provider: "instabox",
      externalId: "m_box1",
      externalName: "default",
      apiBaseUrl: "https://api.instabox.sh",
      onDemandWake: true,
    })
    m.wakeOrStartInstaboxSandbox.mockResolvedValue({ ok: true, action: "start", state: "starting", sandboxId: "m_box1" })
    m.suspendInstaboxSandbox.mockResolvedValue({ ok: true, action: "suspend", state: "suspending", sandboxId: "m_box1" })

    const env = { ...makeApiEnv(SECRET), INSTABOX_API_KEY: "test-key" }
    const wakeRes = await req.human("POST", "/api/community/machines/m-1/cloud-env/wake", {
      env,
      execCtx: makeExecutionCtx().ctx,
    })
    expect(wakeRes.status).toBe(200)
    expect(await wakeRes.json()).toEqual({ ok: true, action: "start", state: "starting", sandboxId: "m_box1" })
    expect(m.markManualCloudEnvWake).toHaveBeenCalledOnce()

    const suspendRes = await req.human("POST", "/api/community/machines/m-1/cloud-env/suspend", {
      env,
      execCtx: makeExecutionCtx().ctx,
    })
    expect(suspendRes.status).toBe(200)
    expect(await suspendRes.json()).toEqual({ ok: true, action: "suspend", state: "suspending", sandboxId: "m_box1" })
  })
})
