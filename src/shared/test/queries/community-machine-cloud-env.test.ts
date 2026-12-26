import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { eq } from "drizzle-orm"
import { communityMachine, communityMachineCloudEnv } from "../../src/db/community-machine-schema"
import { user } from "../../src/db/schema"
import * as machineQueries from "../../src/db/queries/community/machine"
import * as q from "../../src/db/queries/community/machine-cloud-env"
import { createMigratedDb } from "../helpers/migrated-db"

describe("community machine cloud-env queries on migrated SQLite", () => {
  let database: ReturnType<typeof createMigratedDb>

  beforeEach(async () => {
    database = createMigratedDb()
    const { db } = database
    await db.insert(user).values([
      { id: "owner-1", name: "Owner 1", email: "owner1@example.test" },
      { id: "owner-2", name: "Owner 2", email: "owner2@example.test" },
    ]).run()
    await db.insert(communityMachine).values([
      { id: "m-1", userId: "owner-1", status: "offline" },
      { id: "m-2", userId: "owner-2", status: "offline" },
    ]).run()
  })

  afterEach(() => database.sqlite.close())

  it("upserts, reads, updates, isolates by owner, and deletes cloud env bindings", async () => {
    const { db } = database
    const created = await q.upsertCloudEnvForOwner(db, {
      machineId: "m-1",
      ownerUserId: "owner-1",
      provider: "instabox",
      externalId: "m_box1",
      externalName: "default",
      apiBaseUrl: "https://api.instabox.sh",
      onDemandWake: true,
    })
    expect(created).toEqual({
      provider: "instabox",
      externalId: "m_box1",
      externalName: "default",
      apiBaseUrl: "https://api.instabox.sh",
      onDemandWake: true,
      lastWakeRequestedAtMs: null,
    })

    await expect(q.getCloudEnvForOwner(db, "owner-2", "m-1")).resolves.toBeNull()
    await expect(q.getCloudEnvForOwner(db, "owner-1", "m-1")).resolves.toMatchObject({
      machineId: "m-1",
      externalId: "m_box1",
      onDemandWake: true,
    })

    const owner1Machines = await machineQueries.listMachinesForUser(db, "owner-1")
    expect(owner1Machines).toHaveLength(1)
    expect(owner1Machines[0]?.cloudEnv).toEqual(created)
    const owner2Machines = await machineQueries.listMachinesForUser(db, "owner-2")
    expect(owner2Machines).toHaveLength(1)
    expect(owner2Machines[0]?.cloudEnv).toBeUndefined()

    const updated = await q.upsertCloudEnvForOwner(db, {
      machineId: "m-1",
      ownerUserId: "owner-1",
      provider: "instabox",
      externalId: "m_box1",
      externalName: "default-renamed",
      apiBaseUrl: "https://api.instabox.sh",
      onDemandWake: false,
    })
    expect(updated.externalName).toBe("default-renamed")
    expect(updated.onDemandWake).toBe(false)

    await expect(q.deleteCloudEnvForOwner(db, "owner-2", "m-1")).resolves.toBe(false)
    await expect(q.deleteCloudEnvForOwner(db, "owner-1", "m-1")).resolves.toBe(true)
    await expect(q.getCloudEnvForOwner(db, "owner-1", "m-1")).resolves.toBeNull()
  })

  it("atomically debounces auto-wake claims and skips disabled bindings", async () => {
    const { db } = database
    await q.upsertCloudEnvForOwner(db, {
      machineId: "m-1",
      ownerUserId: "owner-1",
      provider: "instabox",
      externalId: "m_box1",
      externalName: "default",
      apiBaseUrl: "https://api.instabox.sh",
      onDemandWake: true,
    })

    const first = await q.tryClaimCloudEnvWake(db, "m-1", 100_000, 20_000)
    expect(first).toMatchObject({ machineId: "m-1", externalId: "m_box1" })

    const debounced = await q.tryClaimCloudEnvWake(db, "m-1", 110_000, 20_000)
    expect(debounced).toBeNull()

    const afterWindow = await q.tryClaimCloudEnvWake(db, "m-1", 120_000, 20_000)
    expect(afterWindow).toMatchObject({ machineId: "m-1", externalId: "m_box1" })

    await q.upsertCloudEnvForOwner(db, {
      machineId: "m-1",
      ownerUserId: "owner-1",
      provider: "instabox",
      externalId: "m_box1",
      externalName: "default",
      apiBaseUrl: "https://api.instabox.sh",
      onDemandWake: false,
    })
    await expect(q.tryClaimCloudEnvWake(db, "m-1", 200_000, 20_000)).resolves.toBeNull()
  })

  it("cascades delete when the parent machine is removed", async () => {
    const { db } = database
    await q.upsertCloudEnvForOwner(db, {
      machineId: "m-1",
      ownerUserId: "owner-1",
      provider: "instabox",
      externalId: "m_box1",
      externalName: "default",
      apiBaseUrl: "https://api.instabox.sh",
      onDemandWake: true,
    })
    await db.delete(communityMachine).where(eq(communityMachine.id, "m-1")).run()
    const rows = await db.select().from(communityMachineCloudEnv)
    expect(rows).toHaveLength(0)
  })
})
