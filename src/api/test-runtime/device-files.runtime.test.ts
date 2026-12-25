/// <reference types="@cloudflare/vitest-plugin/types" />

import { Buffer } from "node:buffer"
import { env, exports } from "cloudflare:workers"
import { BUSINESS_SCHEMA_VERSION, COMMUNITY_BOT_ACTOR_HEADER, COMMUNITY_CONTRACT_HEADER, DEVICE_FILE_MAX_BYTES } from "@alook/shared"
import { queries, schema } from "@alook/shared/db"
import { afterEach, describe, expect, it } from "vitest"
import { getPrimaryDb } from "../src/services/db"
import { deviceFileObjectKey, purgeExpiredDeviceFiles } from "../src/services/device-files"
import { API_SESSION_ACCOUNT_HEADER, API_SESSION_ACCOUNT_MISMATCH_HEADER } from "../src/services/session-auth"
import { createRuntimeHuman, getRuntimeWorker, signSessionCookie } from "./helpers"

const runtimeEnv = env as unknown as { DB: D1Database; COMMUNITY_MEDIA: R2Bucket; BETTER_AUTH_SECRET: string }
const worker = getRuntimeWorker(exports) as ReturnType<typeof getRuntimeWorker> & {
  scheduled(controller: { cron: string; scheduledTime: number }): Promise<void>
}
const origin = "https://alook.ai"
const webTarget = { id: "web", name: "Web / Desktop" }
const { read, send } = fileApi(`${origin}/api/device-files`)
const web = fileApi(`${origin}/api/community/device-files`)
const fileQueries = queries.communityDeviceFile
const owners: string[] = []
const objectKeys: string[] = []

type DeviceFile = queries.communityDeviceFile.DeviceFile

afterEach(async () => {
  for (const owner of owners.splice(0)) {
    await runtimeEnv.DB.prepare("DELETE FROM community_device_file WHERE owner_user_id = ?").bind(owner).run()
  }
  const keys = objectKeys.splice(0)
  if (keys.length > 0) await runtimeEnv.COMMUNITY_MEDIA.delete(keys)
})

async function human(name: string) {
  const session = await createRuntimeHuman(runtimeEnv.DB, runtimeEnv.BETTER_AUTH_SECRET, { name })
  owners.push(session.user.id)
  return session
}

async function anotherSession(userId: string) {
  const token = `rt_tok_${crypto.randomUUID()}`
  const now = new Date().toISOString()
  await getPrimaryDb(runtimeEnv.DB).insert(schema.session).values({
    id: `rt_sess_${crypto.randomUUID()}`,
    userId,
    token,
    expiresAt: "2099-01-01T00:00:00.000Z",
    createdAt: now,
    updatedAt: now,
  })
  return signSessionCookie(token, runtimeEnv.BETTER_AUTH_SECRET)
}

async function pair(userId: string, hostname: string, platform: string) {
  const db = getPrimaryDb(runtimeEnv.DB)
  const { tokenId } = await queries.communityMachine.createPairingToken(db, userId)
  const machine = await queries.communityMachineSession.transitionMachineSessionEpoch(db, {
    type: "rotate", tokenId, metadata: { hostname, platform },
  })
  return { ...machine, headers: { Authorization: `Bearer ${machine.credential}` } }
}

async function hash(bytes: Uint8Array<ArrayBuffer>) {
  return Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex")
}

function fileApi(base: string) {
  return {
    read(path: string, headers?: HeadersInit) {
      return worker.fetch(new Request(`${base}${path}`, { headers }))
    },
    send(headers: Record<string, string>, target: string, name: string, sha256: string, body: BodyInit | null) {
      const query = new URLSearchParams({ target, name, sha256 })
      return worker.fetch(new Request(`${base}/send?${query}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          ...(body instanceof ReadableStream ? {} : { "Content-Length": String(body === null ? 0 : (body as Uint8Array).byteLength) }),
          ...headers,
        },
        body,
      }))
    },
  }
}

async function sent(response: Response, ownerUserId: string) {
  expect(response.status, await response.clone().text()).toBe(201)
  const { file } = await response.json() as { file: DeviceFile }
  objectKeys.push(deviceFileObjectKey(ownerUserId, file.id))
  expect(file.expiresAtMs).toBeGreaterThan(Date.now() + 23 * 60 * 60 * 1000)
  return file
}

async function expectDownload(file: DeviceFile, headers: HeadersInit, bytes: Uint8Array, readFile = read) {
  const response = await readFile(`/${file.id}/download`, headers)
  expect(response.status).toBe(200)
  expect(response.headers.get("Cache-Control")).toContain("no-store")
  expect(response.headers.get("Content-Type")).toBe("application/octet-stream")
  expect(response.headers.get("Content-Disposition")).toContain(`filename*=UTF-8''${encodeURIComponent(file.name)}`)
  expect(response.headers.get("X-Content-SHA256")).toBe(file.sha256)
  expect(response.headers.get("X-Device-File-Size")).toBe(String(file.size))
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array(bytes))
}

describe("device files in workerd", () => {
  it("transfers bytes between paired Android and desktop machines with device and account isolation", async () => {
    const owner = await human("Device File Owner")
    const outsider = await human("Device File Outsider")
    const db = getPrimaryDb(runtimeEnv.DB)
    await queries.productPlan.assignUserPlan(db, owner.user.id, "studio")
    const mac = await pair(owner.user.id, "Mac", "darwin")
    const linux = await pair(owner.user.id, "LargeDroid", "linux")
    const android = await pair(owner.user.id, "K70", "android")
    const spareAndroid = await pair(owner.user.id, "Spare phone", "android")
    const other = await pair(outsider.user.id, "Other", "linux")

    const cookie = { Cookie: owner.cookie, Origin: "https://alook.ai" }
    const targets = await read("/targets", mac.headers)
    expect(targets.status).toBe(200)
    const { targets: listed } = await targets.json() as { targets: Array<{ id: string; name: string }> }
    expect(listed).toHaveLength(5)
    expect(listed).toEqual(expect.arrayContaining([
      { id: mac.machineId, name: "Mac" },
      { id: linux.machineId, name: "LargeDroid" },
      { id: android.machineId, name: "K70" },
      { id: spareAndroid.machineId, name: "Spare phone" },
      webTarget,
    ]))
    expect((await read("/inbox")).status).toBe(401)
    expect((await read("/targets", cookie)).status).toBe(401)
    expect((await read("/inbox", cookie)).status).toBe(401)
    expect((await read("/inbox", { ...android.headers, [COMMUNITY_BOT_ACTOR_HEADER]: "bot" })).status).toBe(403)

    const desktopBytes = Buffer.from("Desktop contents")
    const desktopHash = await hash(desktopBytes)
    const desktopName = "记录 1.zip"
    expect((await send(cookie, android.machineId, desktopName, desktopHash, desktopBytes)).status).toBe(401)
    expect((await send(mac.headers, "phone", desktopName, desktopHash, desktopBytes)).status).toBe(404)
    expect((await send(mac.headers, other.machineId, desktopName, desktopHash, desktopBytes)).status).toBe(404)
    const toAndroid = await sent(await send(mac.headers, android.machineId, desktopName, desktopHash, desktopBytes), owner.user.id)
    expect(toAndroid).toMatchObject({ targetMachineId: android.machineId, name: desktopName, size: desktopBytes.byteLength, sha256: desktopHash })
    const toSpare = await sent(await send(mac.headers, spareAndroid.machineId, "other.zip", desktopHash, desktopBytes), owner.user.id)
    await expect((await read("/inbox", android.headers)).json()).resolves.toEqual({ files: [toAndroid] })
    await expect((await read("/inbox", spareAndroid.headers)).json()).resolves.toEqual({ files: [toSpare] })
    await expectDownload(toAndroid, android.headers, desktopBytes)
    await expectDownload(toSpare, spareAndroid.headers, desktopBytes)
    expect((await read(`/${toAndroid.id}/download`, cookie)).status).toBe(401)

    const phoneBytes = Buffer.from("Phone contents")
    const phoneHash = await hash(phoneBytes)
    const toMac = await sent(await send(android.headers, mac.machineId, "手机记录", phoneHash, phoneBytes), owner.user.id)
    await expect((await read("/inbox", mac.headers)).json()).resolves.toEqual({ files: [toMac] })
    await expect((await read("/inbox", linux.headers)).json()).resolves.toEqual({ files: [] })
    await expect((await read("/inbox", other.headers)).json()).resolves.toEqual({ files: [] })
    await expectDownload(toMac, mac.headers, phoneBytes)

    for (const [file, headers] of [
      [toAndroid, mac.headers],
      [toAndroid, spareAndroid.headers],
      [toSpare, android.headers],
      [toAndroid, other.headers],
      [toMac, android.headers],
      [toMac, linux.headers],
      [toMac, other.headers],
    ] as const) {
      expect((await read(`/${file.id}/download`, headers)).status).toBe(404)
    }
    await queries.communityMachine.revokeCredentialsForMachine(db, owner.user.id, android.machineId)
    expect((await read("/inbox", { ...cookie, ...android.headers })).status).toBe(401)
    expect((await read(`/${toAndroid.id}/download`, android.headers)).status).toBe(401)
  })

  it("exchanges files with a paired phone and shares the Web inbox across sessions of only its owner", async () => {
    const owner = await human("Web File Owner")
    const outsider = await human("Web File Outsider")
    const phone = await pair(owner.user.id, "Phone", "android")
    const otherPhone = await pair(outsider.user.id, "Other Phone", "android")
    const browser = owner.headers({ "Sec-Fetch-Site": "same-origin", [API_SESSION_ACCOUNT_HEADER]: owner.user.id })
    const desktop = owner.headers({ Cookie: await anotherSession(owner.user.id), [API_SESSION_ACCOUNT_HEADER]: owner.user.id })

    const targets = await web.read("/targets", browser)
    expect(targets.status).toBe(200)
    expect(targets.headers.get(COMMUNITY_CONTRACT_HEADER)).toBe(String(BUSINESS_SCHEMA_VERSION))
    await expect(targets.json()).resolves.toEqual({ targets: [{ id: phone.machineId, name: "Phone" }, webTarget] })

    const fromBrowser = Buffer.from("From browser")
    const browserHash = await hash(fromBrowser)
    const write = { ...browser, Origin: origin }
    expect((await web.send(write, otherPhone.machineId, "different-account.txt", browserHash, fromBrowser)).status).toBe(404)
    const toPhone = await sent(await web.send(write, phone.machineId, "网页文件.txt", browserHash, fromBrowser), owner.user.id)
    await expectDownload(toPhone, phone.headers, fromBrowser)
    expect((await web.read(`/${toPhone.id}/download`, browser)).status).toBe(404)

    const fromPhone = Buffer.from("From phone")
    const phoneHash = await hash(fromPhone)
    const toWeb = await sent(await send(phone.headers, webTarget.id, "手机文件.txt", phoneHash, fromPhone), owner.user.id)
    expect(toWeb.targetMachineId).toBe(webTarget.id)
    await expect((await web.read(`/inbox?target=${phone.machineId}`, desktop)).json()).resolves.toEqual({ files: [toWeb] })
    await expectDownload(toWeb, desktop, fromPhone, web.read)
    expect((await read(`/${toWeb.id}/download`, phone.headers)).status).toBe(404)
    await expect((await read("/inbox?target=web", phone.headers)).json()).resolves.toEqual({
      files: [{ ...toPhone, downloadedAtMs: expect.any(Number) }],
    })

    const otherFile = await sent(await send(otherPhone.headers, webTarget.id, "other.txt", phoneHash, fromPhone), outsider.user.id)
    await expect((await web.read("/inbox", outsider.headers())).json()).resolves.toEqual({ files: [otherFile] })
    expect((await web.read(`/${toWeb.id}/download`, outsider.headers())).status).toBe(404)
    expect((await web.read(`/${otherFile.id}/download`, desktop)).status).toBe(404)

    const self = await sent(await web.send(write, webTarget.id, "saved.txt", browserHash, fromBrowser), owner.user.id)
    const { files } = await (await web.read("/inbox", desktop)).json() as { files: DeviceFile[] }
    expect(files).toHaveLength(2)
    expect(files).toEqual(expect.arrayContaining([{ ...toWeb, downloadedAtMs: expect.any(Number) }, self]))
    await expectDownload(self, desktop, fromBrowser, web.read)
  })

  it("enforces same-origin human authentication and rejects stale-account requests across the Web file endpoints", async () => {
    const owner = await human("Web Session Owner")
    const nextAccount = await human("Web Session Next Account")
    const phone = await pair(owner.user.id, "Authorized Phone", "android")
    const browser = owner.headers({ Origin: origin, [API_SESSION_ACCOUNT_HEADER]: owner.user.id })
    const bytes = Buffer.from("private")
    const sha256 = await hash(bytes)
    const file = await sent(await web.send(browser, webTarget.id, "private.txt", sha256, bytes), owner.user.id)
    const upload = (headers: Record<string, string>) => web.send(headers, webTarget.id, "rejected.txt", sha256, bytes)
    const download = (headers: Record<string, string>) => web.read(`/${file.id}/download`, headers)
    const anonymous = { Origin: origin, [COMMUNITY_CONTRACT_HEADER]: String(BUSINESS_SCHEMA_VERSION) }
    const stale = nextAccount.headers({ Origin: origin, [API_SESSION_ACCOUNT_HEADER]: owner.user.id })

    for (const request of [
      (headers: Record<string, string>) => web.read("/targets", headers),
      (headers: Record<string, string>) => web.read("/inbox", headers),
      download,
      upload,
    ]) {
      expect((await request(anonymous)).status).toBe(401)
      expect((await request({ ...anonymous, ...phone.headers })).status).toBe(401)
      expect((await request({ ...browser, ...phone.headers })).status).toBe(401)
      expect((await request({ ...browser, [COMMUNITY_BOT_ACTOR_HEADER]: "bot" })).status).toBe(403)
      const mismatch = await request(stale)
      expect(mismatch.status).toBe(409)
      expect(mismatch.headers.get(API_SESSION_ACCOUNT_MISMATCH_HEADER)).toBe("1")
    }

    expect((await upload(owner.headers())).status).toBe(403)
    const crossOrigin = owner.headers({ Origin: "https://untrusted.alook.ai" })
    expect((await upload(crossOrigin)).status).toBe(403)
    expect((await download(crossOrigin)).status).toBe(403)
    expect((await upload({ ...browser, "Sec-Fetch-Site": "cross-site" })).status).toBe(403)
    expect((await download(owner.headers({ "Sec-Fetch-Site": "same-site" }))).status).toBe(403)

    const bot = await queries.communityBot.createBot(getPrimaryDb(runtimeEnv.DB), {
      ownerId: owner.user.id, machineId: phone.machineId, name: "File Test Bot", runtime: "codex-cli",
    })
    const botCookie = await anotherSession(bot.botId)
    expect((await web.read("/targets", { ...anonymous, Cookie: botCookie })).status).toBe(401)
    await expect((await web.read("/inbox", browser)).json()).resolves.toEqual({ files: [file] })
    await expect((await web.read("/inbox", nextAccount.headers())).json()).resolves.toEqual({ files: [] })
  })

  it("verifies SHA-256 and bounds declared uploads while accepting empty and larger files", async () => {
    const owner = await human("Device File Limits")
    const machine = await pair(owner.user.id, "Limits", "linux")
    const data = new Uint8Array(24 * 1024 * 1024)
    data[data.length - 1] = 42
    const checksum = await hash(data)
    const short = data.slice(-1)

    expect((await send(machine.headers, machine.machineId, "../secret.txt", checksum, short)).status).toBe(400)
    expect((await send(machine.headers, machine.machineId, "mismatch.bin", checksum, short)).status).toBe(400)
    expect((await send({ ...machine.headers, "Content-Length": String(DEVICE_FILE_MAX_BYTES + 1) }, machine.machineId, "large.bin", checksum, short)).status).toBe(413)
    expect((await send({ ...machine.headers, "Content-Length": "5" }, machine.machineId, "length.bin", checksum, short)).status).toBe(400)
    const unsized = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(short); controller.close() } })
    expect((await send(machine.headers, machine.machineId, "stream.bin", checksum, unsized)).status).toBe(411)
    await expect((await read("/inbox", machine.headers)).json()).resolves.toEqual({ files: [] })
    await expect(runtimeEnv.DB.prepare("SELECT id FROM community_device_file WHERE owner_user_id = ?").bind(owner.user.id).first()).resolves.toBeNull()

    const max = await sent(await send(machine.headers, machine.machineId, "最大.bin", checksum, data), owner.user.id)
    expect(max.size).toBe(data.byteLength)
    const meta = await runtimeEnv.COMMUNITY_MEDIA.head(deviceFileObjectKey(owner.user.id, max.id))
    expect(meta?.size).toBe(data.byteLength)
    const empty = new Uint8Array(0)
    const emptyFile = await sent(await send(machine.headers, machine.machineId, "empty.txt", await hash(empty), null), owner.user.id)
    await expectDownload(emptyFile, machine.headers, empty)
  })

  it("lets the receiver delete a file and the sender take it back, with its stored bytes", async () => {
    const owner = await human("Device File Delete")
    const phone = await pair(owner.user.id, "Phone", "android")
    const browser = owner.headers({ Origin: origin, [API_SESSION_ACCOUNT_HEADER]: owner.user.id })
    const bytes = Buffer.from("remove me")
    const sha256 = await hash(bytes)
    const toPhone = await sent(await web.send(browser, phone.machineId, "phone.txt", sha256, bytes), owner.user.id)
    const toWeb = await sent(await web.send(browser, webTarget.id, "web.txt", sha256, bytes), owner.user.id)
    const remove = (base: string, id: string, headers: Record<string, string>) =>
      worker.fetch(new Request(`${origin}${base}/${id}`, { method: "DELETE", headers }))
    const toSelf = await sent(await send(phone.headers, phone.machineId, "self.txt", sha256, bytes), owner.user.id)
    expect((await remove("/api/community/device-files", toSelf.id, browser)).status).toBe(404)
    expect((await remove("/api/device-files", toWeb.id, phone.headers)).status).toBe(404)
    expect((await remove("/api/community/device-files", toWeb.id, owner.headers({ Origin: "https://untrusted.alook.ai" }))).status).toBe(403)
    expect((await remove("/api/community/device-files", toWeb.id, browser)).status).toBe(200)
    await expect((await web.read("/sent", browser)).json()).resolves.toEqual({ files: [toPhone] })
    await expectDownload(toPhone, phone.headers, bytes)
    const { files: [seen] } = await (await web.read("/sent", browser)).json() as { files: DeviceFile[] }
    expect(seen?.downloadedAtMs).toBeGreaterThan(Date.now() - 60_000)
    expect((await remove("/api/community/device-files", toPhone.id, browser)).status).toBe(200)
    expect((await remove("/api/device-files", toSelf.id, phone.headers)).status).toBe(200)
    await expect((await web.read("/inbox", browser)).json()).resolves.toEqual({ files: [] })
    await expect((await read("/inbox", phone.headers)).json()).resolves.toEqual({ files: [] })
    await expect(runtimeEnv.COMMUNITY_MEDIA.head(deviceFileObjectKey(owner.user.id, toWeb.id))).resolves.toBeNull()
  })

  it("hides pending and expired rows and retries expiry when deletion fails before removing D1 metadata", async () => {
    const owner = await human("Device File Expiry")
    const machine = await pair(owner.user.id, "Expiry", "linux")
    const { headers, machineId } = machine
    const bytes = Buffer.from("keep while active")
    const sha256 = await hash(bytes)
    const active = await sent(await send(headers, machineId, "active.txt", sha256, bytes), owner.user.id)
    const expired = await sent(await send(headers, machineId, "expired.txt", sha256, bytes), owner.user.id)
    const pending = { ...active, id: `df_${crypto.randomUUID()}`, ownerUserId: owner.user.id }
    const db = getPrimaryDb(runtimeEnv.DB)
    await fileQueries.reserveDeviceFile(db, pending)
    const pendingKey = deviceFileObjectKey(owner.user.id, pending.id)
    objectKeys.push(pendingKey)
    await runtimeEnv.COMMUNITY_MEDIA.put(pendingKey, bytes)
    expect((await read(`/${pending.id}/download`, headers)).status).toBe(404)

    await runtimeEnv.DB.prepare("UPDATE community_device_file SET expires_at_ms = ? WHERE owner_user_id = ? AND id IN (?, ?)")
      .bind(Date.now() - 1_000, owner.user.id, expired.id, pending.id).run()
    await expect((await read("/inbox", headers)).json()).resolves.toEqual({ files: [active] })
    expect((await read(`/${expired.id}/download`, headers)).status).toBe(404)

    await expect(purgeExpiredDeviceFiles(db, { delete: async () => { throw new Error("test storage failure") } })).rejects.toThrow("test storage failure")
    const expiredKey = deviceFileObjectKey(owner.user.id, expired.id)
    await expect(runtimeEnv.COMMUNITY_MEDIA.head(expiredKey)).resolves.not.toBeNull()
    expect((await fileQueries.listExpiredDeviceFiles(db, Date.now())).map(({ id }) => id)).toEqual(expect.arrayContaining([expired.id, pending.id]))

    await worker.scheduled({ cron: "*/15 * * * *", scheduledTime: Date.now() })
    await expect(runtimeEnv.COMMUNITY_MEDIA.head(expiredKey)).resolves.toBeNull()
    await expect(runtimeEnv.COMMUNITY_MEDIA.head(pendingKey)).resolves.toBeNull()
    const remaining = await runtimeEnv.DB.prepare("SELECT id FROM community_device_file WHERE owner_user_id = ?")
      .bind(owner.user.id).all<{ id: string }>()
    expect(remaining.results).toEqual([{ id: active.id }])
    await expectDownload(active, headers, bytes)
  })
})
