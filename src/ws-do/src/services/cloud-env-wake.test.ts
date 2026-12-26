import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Logger } from "@alook/shared"

const mocks = vi.hoisted(() => ({
  tryClaimCloudEnvWake: vi.fn(),
  wakeOrStartInstaboxSandbox: vi.fn(),
}))

vi.mock("@alook/shared", async (original) => {
  const actual = await original<typeof import("@alook/shared")>()
  return {
    ...actual,
    wakeOrStartInstaboxSandbox: mocks.wakeOrStartInstaboxSandbox,
  }
})

vi.mock("@alook/shared/db", () => ({
  createDb: vi.fn(() => ({})),
  queries: {
    communityMachineCloudEnv: {
      tryClaimCloudEnvWake: mocks.tryClaimCloudEnvWake,
    },
  },
}))

import { autoWakeCloudEnvForMachine } from "./cloud-env-wake"

function makeLogger(): Logger {
  const log = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn(),
  }
  log.child.mockReturnValue(log)
  return log as unknown as Logger
}

describe("ws-do autoWakeCloudEnvForMachine", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("skips when INSTABOX_API_KEY is not configured", async () => {
    const ok = await autoWakeCloudEnvForMachine({ DB: {} as D1Database }, "m-1", makeLogger())
    expect(ok).toBe(false)
    expect(mocks.tryClaimCloudEnvWake).not.toHaveBeenCalled()
  })

  it("skips when binding is disabled, missing, or debounced", async () => {
    mocks.tryClaimCloudEnvWake.mockResolvedValueOnce(null)
    const ok = await autoWakeCloudEnvForMachine(
      { DB: {} as D1Database, INSTABOX_API_KEY: "test-key" },
      "m-1",
      makeLogger(),
    )
    expect(ok).toBe(false)
    expect(mocks.wakeOrStartInstaboxSandbox).not.toHaveBeenCalled()
  })

  it("triggers Instabox wake when claimed", async () => {
    mocks.tryClaimCloudEnvWake.mockResolvedValueOnce({
      machineId: "m-1",
      ownerUserId: "owner-1",
      provider: "instabox",
      externalId: "m_box1",
      externalName: "default",
      apiBaseUrl: "https://api.instabox.sh",
      onDemandWake: true,
    })
    mocks.wakeOrStartInstaboxSandbox.mockResolvedValueOnce({
      ok: true,
      action: "wake",
      state: "running",
    })

    const ok = await autoWakeCloudEnvForMachine(
      { DB: {} as D1Database, INSTABOX_API_KEY: "test-key" },
      "m-1",
      makeLogger(),
    )
    expect(ok).toBe(true)
    expect(mocks.wakeOrStartInstaboxSandbox).toHaveBeenCalledWith(
      {
        apiKey: "test-key",
        sandboxId: "m_box1",
        apiBaseUrl: "https://api.instabox.sh",
      },
      fetch,
    )
  })
})
