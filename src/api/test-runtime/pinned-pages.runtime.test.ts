/// <reference types="@cloudflare/vitest-plugin/types" />

import { env, exports } from "cloudflare:workers"
import { BUSINESS_SCHEMA_VERSION, COMMUNITY_CONTRACT_HEADER, type CommunityPinnedPage } from "@alook/shared"
import { expect, it } from "vitest"
import { createRuntimeHuman, getRuntimeWorker } from "./helpers"

const runtimeEnv = env as unknown as { DB: D1Database; BETTER_AUTH_SECRET: string }
const worker = getRuntimeWorker(exports)
const origin = "https://alook.ai"

async function browser(name: string) {
  const session = await createRuntimeHuman(runtimeEnv.DB, runtimeEnv.BETTER_AUTH_SECRET, { name })
  return (path: string, method = "GET", body?: unknown) => worker.fetch(new Request(`${origin}/api/community/pinned-pages${path}`, {
    method,
    headers: session.headers({ Origin: origin, "Content-Type": "application/json" }),
    body: body === undefined ? undefined : JSON.stringify(body),
  }))
}

it("shares pinned pages across one owner's sessions and no one else's", async () => {
  const owner = await browser("Pin Owner")
  const other = await browser("Pin Other")
  const created = await owner("", "POST", { title: "Board", url: "https://PAGE.test/a" })
  expect(created.status).toBe(201)
  const { page } = await created.json() as { page: CommunityPinnedPage }
  expect(page).toMatchObject({ title: "Board", url: "https://page.test/a" })
  await expect((await owner("")).json()).resolves.toMatchObject({ pages: [page] })
  await expect((await other("")).json()).resolves.toMatchObject({ pages: [] })
  expect((await other(`/${page.id}`, "DELETE")).status).toBe(404)
  expect((await owner("", "POST", { title: "Bad", url: "http://page.test" })).status).toBe(400)
  expect((await owner(`/${page.id}`, "DELETE")).status).toBe(200)
  await expect((await owner("")).json()).resolves.toMatchObject({ pages: [] })
  const anonymous = { [COMMUNITY_CONTRACT_HEADER]: String(BUSINESS_SCHEMA_VERSION) }
  expect((await worker.fetch(new Request(`${origin}/api/community/pinned-pages`, { headers: anonymous }))).status).toBe(401)
})
