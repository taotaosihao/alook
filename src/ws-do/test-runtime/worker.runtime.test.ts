/// <reference types="@cloudflare/vitest-plugin/types" />

import { createDb, queries } from "@alook/shared/db"
import { runInDurableObject } from "cloudflare:test"
import { env, exports } from "cloudflare:workers"
import { describe, expect, it } from "vitest"
import { resolveRateLimitShardName } from "../src/rate-limit-sharding"

const runtimeEnv = env as unknown as {
  DB: D1Database
  RATE_LIMIT_DO: DurableObjectNamespace
  WS_DO: DurableObjectNamespace
}

const worker = (exports as unknown as {
  default: { fetch(request: Request): Promise<Response> }
}).default

describe("ws-do workerd runtime", () => {
  it("loads production migrations and serves the production entrypoint", async () => {
    const schema = await runtimeEnv.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    ).bind("community_machine").first<{ name: string }>()
    expect(schema?.name).toBe("community_machine")

    const response = await worker.fetch(new Request("https://worker.test/health"))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status: "ok" })
  })

  it("uses a real Durable Object for strongly consistent rate limits", async () => {
    const key = crypto.randomUUID()
    const check = () => worker.fetch(new Request("https://worker.test/rate-limit/check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "runtime-test", key, windowMs: 60_000, max: 2 }),
    }))

    await expect((await check()).json()).resolves.toEqual({ allowed: true })
    await expect((await check()).json()).resolves.toEqual({ allowed: true })
    await expect((await check()).json()).resolves.toMatchObject({ allowed: false })
  })

  it("isolates keys and scopes on sharded warm DOs with zero storage writes or alarms while keeping >60s limits durable", async () => {
    const baseKey = `user:${crypto.randomUUID()}`
    const shortCheck = (name: string, key: string, windowMs = 10_000, max = 1) =>
      worker.fetch(new Request("https://worker.test/rate-limit/check", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, key, windowMs, max }),
      }))

    const shardName = resolveRateLimitShardName("community:msgSend", baseKey)
    expect(shardName).toMatch(/^wnam-shard:(?:[0-9]|1[0-5])$/)

    await expect((await shortCheck("community:msgSend", baseKey, 10_000, 1)).json()).resolves.toEqual({ allowed: true })
    await expect((await shortCheck("community:msgSend", baseKey, 10_000, 1)).json()).resolves.toMatchObject({
      allowed: false,
      retryAfterSec: expect.any(Number),
    })

    // Colon-containing scope/key boundaries stay isolated even on the same shard DO directly.
    const shardStub = runtimeEnv.RATE_LIMIT_DO.get(runtimeEnv.RATE_LIMIT_DO.idFromName(shardName))
    const directSharded = (body: unknown) => shardStub.fetch(new Request("https://worker.test/check-sharded", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }))
    const tag = crypto.randomUUID()
    await expect((await directSharded({ scope: `a:${tag}`, key: "b", windowMs: 10_000, max: 1 })).json()).resolves.toEqual({ allowed: true })
    await expect((await directSharded({ scope: `a:${tag}`, key: "b", windowMs: 10_000, max: 1 })).json()).resolves.toMatchObject({ allowed: false })
    await expect((await directSharded({ scope: "a", key: `${tag}:b`, windowMs: 10_000, max: 1 })).json()).resolves.toEqual({ allowed: true })

    // Sharded hot path performs zero SQLite storage writes and schedules no alarm.
    await runInDurableObject(shardStub, async (_instance, state) => {
      const entries = await state.storage.list()
      expect(entries.size).toBe(0)
      expect(await state.storage.getAlarm()).toBeNull()
    })

    // Long fixed windows (> 60s) remain on durable per-key wnam: DOs with storage + cleanup alarm.
    const longKey = `feedback-${crypto.randomUUID()}`
    await expect((await shortCheck("community:feedback", longKey, 3_600_000, 2)).json()).resolves.toEqual({ allowed: true })
    const longStub = runtimeEnv.RATE_LIMIT_DO.get(
      runtimeEnv.RATE_LIMIT_DO.idFromName(`wnam:community:feedback:${longKey}`),
    )
    await runInDurableObject(longStub, async (_instance, state) => {
      expect(await state.storage.get("state")).toMatchObject({ count: 1 })
      expect(await state.storage.getAlarm()).toBeTypeOf("number")
    })

    // Upfront router validation and strict /check-sharded boundary validation reject invalid inputs with 400.
    expect((await shortCheck("community:msgSend", baseKey, 0, 1)).status).toBe(400)
    expect((await shortCheck("community:msgSend", baseKey, 10_000, -1)).status).toBe(400)
    expect((await directSharded({ scope: "community:feedback", key: baseKey, windowMs: 60_001, max: 1 })).status).toBe(400)
    expect((await directSharded({ scope: "", key: baseKey, windowMs: 10_000, max: 1 })).status).toBe(400)
    expect((await directSharded({ scope: "community:msgSend", key: "", windowMs: 10_000, max: 1 })).status).toBe(400)
    expect((await shardStub.fetch(new Request("https://worker.test/check-sharded", {
      method: "POST",
      body: "not-json",
    }))).status).toBe(400)
  })

  it("persists the counter across stubs for the same Durable Object id", async () => {
    const id = runtimeEnv.RATE_LIMIT_DO.idFromName(`runtime-${crypto.randomUUID()}`)
    const request = () => new Request("https://worker.test/check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ windowMs: 60_000, max: 1 }),
    })

    const first = await runtimeEnv.RATE_LIMIT_DO.get(id).fetch(request())
    await expect(first.json()).resolves.toEqual({ allowed: true })

    const second = await runtimeEnv.RATE_LIMIT_DO.get(id).fetch(request())
    expect(second.status).toBe(200)
    await expect(second.json()).resolves.toMatchObject({
      allowed: false,
      retryAfterSec: expect.any(Number),
    })
  })

  it("resets expired storage and rejects invalid Durable Object requests", async () => {
    // 1. Cold hydration resets pre-existing expired storage row on first check.
    const coldId = runtimeEnv.RATE_LIMIT_DO.idFromName(`runtime-cold-${crypto.randomUUID()}`)
    const coldStub = runtimeEnv.RATE_LIMIT_DO.get(coldId)
    await runInDurableObject(coldStub, async (_instance, state) => {
      await state.storage.put("state", { count: 1, windowStart: Date.now() - 60_001 })
    })
    const checkCold = () => coldStub.fetch(new Request("https://worker.test/check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ windowMs: 60_000, max: 1 }),
    }))
    await expect((await checkCold()).json()).resolves.toEqual({ allowed: true })
    await expect((await checkCold()).json()).resolves.toMatchObject({ allowed: false })

    // 2. Warm in-memory hot window rolls over automatically after windowMs elapses.
    const id = runtimeEnv.RATE_LIMIT_DO.idFromName(`runtime-${crypto.randomUUID()}`)
    const stub = runtimeEnv.RATE_LIMIT_DO.get(id)
    const checkWarm = () => stub.fetch(new Request("https://worker.test/check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ windowMs: 25, max: 1 }),
    }))
    await expect((await checkWarm()).json()).resolves.toEqual({ allowed: true })
    await new Promise((resolve) => setTimeout(resolve, 40))
    await expect((await checkWarm()).json()).resolves.toEqual({ allowed: true })

    const invalid = await stub.fetch(new Request("https://worker.test/check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ windowMs: 0, max: -1 }),
    }))
    expect(invalid.status).toBe(400)

    const malformed = await stub.fetch(new Request("https://worker.test/check", {
      method: "POST",
      body: "not json",
    }))
    expect(malformed.status).toBe(400)

    const missing = await stub.fetch(new Request("https://worker.test/missing", {
      method: "POST",
    }))
    expect(missing.status).toBe(404)
  })

  it("round trips a virtual display frame through a paired machine WebSocket", async () => {
    const db = createDb(runtimeEnv.DB)
    const owner = await queries.user.createUser(db, { name: "Preview owner", email: `${crypto.randomUUID()}@runtime.test` })
    const { tokenId } = await queries.communityMachine.createPairingToken(db, owner.id)
    const metadata = { platform: "android", hostname: "Android", daemonVersion: "0.1.132", arch: "arm64" }
    const paired = await queries.communityMachineSession.transitionMachineSessionEpoch(db, { type: "rotate", tokenId, metadata })
    const [name] = await queries.communityMachine.getActiveDoNamesForMachine(db, paired.machineId)
    const stub = runtimeEnv.WS_DO.get(runtimeEnv.WS_DO.idFromName(`community-machine:${name}`))
    const response = await stub.fetch(new Request("https://worker.test/", {
      headers: { Upgrade: "websocket", Authorization: `Bearer ${paired.credential}` },
    }))
    expect(response.status).toBe(101)
    const client = response.webSocket!
    client.accept()
    try {
      const requestId = crypto.randomUUID()
      const jpeg = "/9j/" + "AAAA".repeat(24000)
      client.addEventListener("message", event => {
        const frame = JSON.parse(String(event.data))
        if (frame.type === "machine:phone_preview" && frame.requestId === requestId) {
          client.send(JSON.stringify({ type: "machine:tunnel_res", status: 200, requestId, phonePreview: { available: true, jpeg } }))
        }
      })
      client.send(JSON.stringify({ ...metadata, type: "ready", runtimeReport: [], capabilities: ["control-heartbeat-v1", "phone-preview-v1"] }))
      await expect.poll(async () => (await queries.communityMachine.getMachineByIdForUser(db, owner.id, paired.machineId))?.status).toBe("online")
      const result = await worker.fetch(new Request(`https://worker.test/community-machine/by-id/${paired.machineId}/tunnel`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "machine:phone_preview", action: "frame", requestId, machineId: paired.machineId, ownerUserId: owner.id }),
      }))
      expect(result.status).toBe(200)
      await expect(result.json()).resolves.toMatchObject({ requestId, phonePreview: { available: true, jpeg } })
    } finally { client.close(1000, "complete") }
  })

  it("upgrades through the real WebSocket Durable Object", async () => {
    const id = runtimeEnv.WS_DO.idFromName(`runtime-${crypto.randomUUID()}`)
    const response = await runtimeEnv.WS_DO.get(id).fetch(new Request(
      "https://worker.test/?userId=runtime-user",
      { headers: { Upgrade: "websocket" } },
    ))

    expect(response.status).toBe(101)
    expect(response.webSocket).not.toBeNull()
    const client = response.webSocket!
    client.accept()
    const closed = new Promise<CloseEvent>((resolve) => {
      client.addEventListener("close", resolve, { once: true })
    })
    client.close(1000, "runtime test complete")

    await expect(closed).resolves.toMatchObject({
      code: 1000,
      reason: "runtime test complete",
      wasClean: true,
    })
  })

  it("forwards single-user and bulk broadcasts with bounded timeout signals through real Durable Objects", async () => {
    const userId = `runtime-broadcast-${crypto.randomUUID()}`
    const single = await worker.fetch(new Request(`https://worker.test/broadcast/user/${userId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "runtime.ping" }),
    }))
    expect(single.status).toBe(200)
    await expect(single.json()).resolves.toEqual({ sent: 0 })

    const bulk = await worker.fetch(new Request("https://worker.test/broadcast/users", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userIds: [userId], message: { type: "runtime.ping" } }),
    }))
    expect(bulk.status).toBe(200)
    await expect(bulk.json()).resolves.toEqual({ sent: 0 })
  })

  it("allows N-1 headerless bodyless POSTs to machine control routes in workerd while still rejecting text/plain and Origin", async () => {
    const id = crypto.randomUUID()
    for (const path of [
      `/community-machine/do-${id}/force-close`,
      `/community-machine/by-id/mach-${id}/forward-stop`,
      `/community-machine/by-id/mach-${id}/forward-refresh`,
      `/community-machine/by-id/mach-${id}/forward-update`,
    ]) {
      const res = await worker.fetch(new Request(`https://worker.test${path}`, { method: "POST" }))
      expect(res.status).not.toBe(415)
      expect(res.status).toBe(200)
    }

    const wrongType = await worker.fetch(new Request(`https://worker.test/broadcast/user/u-${id}`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ type: "runtime.ping" }),
    }))
    expect(wrongType.status).toBe(415)

    const crossOrigin = await worker.fetch(new Request(`https://worker.test/broadcast/user/u-${id}`, {
      method: "POST",
      headers: {
        Origin: "https://evil.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ type: "runtime.ping" }),
    }))
    expect(crossOrigin.status).toBe(403)
  })
})
