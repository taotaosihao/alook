import { describe, expect, it, vi } from "vitest"
import {
  normalizeInstaboxBaseUrl,
  suspendInstaboxSandbox,
  wakeOrStartInstaboxSandbox,
} from "../src/community/instabox-client"

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

describe("instabox client", () => {
  it("validates and normalizes api base URLs", () => {
    expect(normalizeInstaboxBaseUrl("https://api.instabox.sh/")).toBe("https://api.instabox.sh")
    expect(() => normalizeInstaboxBaseUrl("http://api.instabox.sh")).toThrow("Instabox API base URL must use https")
  })

  it("returns noop without mutating when sandbox is already running", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({ id: "m_1", name: "default", state: "running" }),
    )
    const result = await wakeOrStartInstaboxSandbox({ apiKey: "secret", sandboxId: "m_1" }, fetchMock)
    expect(result).toEqual({ ok: true, action: "noop", state: "running", sandboxId: "m_1" })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("uses /wake when sandbox was idle auto-suspended", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({
        id: "m_1",
        name: "default",
        state: "suspended",
        autoSuspendedAt: "2026-12-25T00:00:00Z",
      }))
      .mockResolvedValueOnce(jsonResponse({ id: "m_1", name: "default", state: "running" }))

    const result = await wakeOrStartInstaboxSandbox({ apiKey: "secret", sandboxId: "m_1" }, fetchMock)
    expect(result).toEqual({ ok: true, action: "wake", state: "starting", sandboxId: "m_1" })
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://api.instabox.sh/v1/machines/m_1/wake")
    const headers = fetchMock.mock.calls[1]?.[1]?.headers as Record<string, string>
    expect(headers["Idempotency-Key"]).toMatch(/^alook-wake-m_1-/)
  })

  it("uses /start when sandbox was manually suspended or stopped", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({
        id: "m_1",
        name: "default",
        state: "suspended",
        autoSuspendedAt: null,
      }))
      .mockResolvedValueOnce(jsonResponse({ id: "m_1", name: "default", state: "running" }))

    const result = await wakeOrStartInstaboxSandbox({ apiKey: "secret", sandboxId: "m_1" }, fetchMock)
    expect(result).toEqual({ ok: true, action: "start", state: "starting", sandboxId: "m_1" })
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://api.instabox.sh/v1/machines/m_1/start")
  })

  it("returns structured cooldown error on 409 machine_cooldown", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ id: "m_1", name: "default", state: "stopped" }))
      .mockResolvedValueOnce(jsonResponse({
        error: { code: "machine_cooldown", message: "Cooldown active", retryAfterSeconds: 45 },
      }, 409))

    const result = await wakeOrStartInstaboxSandbox({ apiKey: "secret", sandboxId: "m_1" }, fetchMock)
    expect(result).toEqual({
      ok: false,
      status: 409,
      code: "machine_cooldown",
      message: "Cooldown active",
      retryAfterSeconds: 45,
    })
  })

  it("suspends a running sandbox and no-ops an already suspended sandbox", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ id: "m_1", name: "default", state: "running" }))
      .mockResolvedValueOnce(jsonResponse({ id: "m_1", name: "default", state: "suspended" }))
      .mockResolvedValueOnce(jsonResponse({ id: "m_1", name: "default", state: "suspended" }))

    const first = await suspendInstaboxSandbox({ apiKey: "secret", sandboxId: "m_1" }, fetchMock)
    expect(first).toEqual({ ok: true, action: "suspend", state: "suspending", sandboxId: "m_1" })
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://api.instabox.sh/v1/machines/m_1/suspend")
    const headers = fetchMock.mock.calls[1]?.[1]?.headers as Record<string, string>
    expect(headers["Idempotency-Key"]).toMatch(/^alook-suspend-m_1-/)

    const second = await suspendInstaboxSandbox({ apiKey: "secret", sandboxId: "m_1" }, fetchMock)
    expect(second).toEqual({ ok: true, action: "noop", state: "suspended", sandboxId: "m_1" })
  })
})
