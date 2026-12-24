import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { QueryClient } from "@tanstack/react-query"
import { COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION, type CommunityPinnedPage } from "@alook/shared"
import { CommunityTestProvider } from "@/test/community-owner-fixture"
import { fireEvent, render, screen, waitFor, within } from "@/test/react-dom-harness"
import { workbenchPagePinsStorageKey } from "@/lib/community/account-local-storage"
import { WorkbenchPages } from "./workbench-pages"

const account = "pin-owner"
const path = "/api/community/pinned-pages"
const storageKey = workbenchPagePinsStorageKey(account)
const pageUrl = "https://page.alook.ai/p/sprint-board?view=compact#today"
let server: CommunityPinnedPage[]
let api: ReturnType<typeof vi.fn<(path: string, init: RequestInit) => Promise<Response>>>
let failNextPost: number | null

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { [COMMUNITY_CONTRACT_HEADER]: String(COMMUNITY_CONTRACT_VERSION) } })
}
const pin = (title: string, url: string): CommunityPinnedPage => ({ id: `pin_${title.replaceAll(" ", "_")}`, title, url, createdAt: "2026-12-24T00:00:00.000Z" })
const posts = () => api.mock.calls.filter(([, init]) => init.method === "POST").map(([, init]) => JSON.parse(String(init.body)) as unknown)

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<CommunityTestProvider userId={account} client={client}><WorkbenchPages ownerUserId={account} /></CommunityTestProvider>)
}

async function fillPinForm(title: string, url: string) {
  fireEvent.click(screen.getByRole("button", { name: "Pin page" }))
  const dialog = within(await screen.findByRole("dialog", { name: "Pin page" }))
  fireEvent.change(dialog.getByLabelText("Name"), { target: { value: title } })
  fireEvent.change(dialog.getByLabelText("Page link"), { target: { value: url } })
  fireEvent.click(dialog.getByRole("button", { name: "Pin page" }))
  return dialog
}

beforeEach(() => {
  server = []
  failNextPost = null
  api = vi.fn(async (request: string, init: RequestInit) => {
    if (init.method === "POST") {
      if (failNextPost) { const status = failNextPost; failNextPost = null; return json({ contractVersion: COMMUNITY_CONTRACT_VERSION, error: { code: "idempotency_conflict", message: "limit", retryable: false } }, status) }
      const { title, url } = JSON.parse(String(init.body)) as { title: string; url: string }
      const page = { ...(server.find((entry) => entry.url === url) ?? pin(title, url)), title }
      server = [page, ...server.filter((entry) => entry.url !== url)]
      return json({ page }, 201)
    }
    if (init.method === "DELETE") {
      server = server.filter((entry) => request !== `${path}/${entry.id}`)
      return json({ ok: true })
    }
    return json({ pages: server })
  })
  vi.stubGlobal("fetch", api)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe("Pinned pages", () => {
  it("saves pins to the account, so another device sees them, and unpins", async () => {
    const first = mount()
    await screen.findByText("No pinned pages")
    await fillPinForm("  Sprint board  ", pageUrl)
    await screen.findByRole("link", { name: /Sprint board/ })
    expect(posts()).toEqual([{ title: "Sprint board", url: pageUrl }])
    first.unmount()

    mount()
    const link = await screen.findByRole("link", { name: /Sprint board/ })
    expect(link).toHaveAttribute("href", pageUrl)
    expect(link).toHaveAttribute("rel", "noopener noreferrer")
    fireEvent.click(screen.getByRole("button", { name: "Unpin Sprint board" }))
    await screen.findByText("No pinned pages")
    expect(server).toEqual([])
  })

  it("moves pins saved by an earlier version into the account once", async () => {
    server = [pin("Renamed elsewhere", pageUrl)]
    window.localStorage.setItem(storageKey, JSON.stringify([
      { title: "Old name", url: pageUrl },
      { title: "Notes", url: "https://page.alook.ai/p/notes" },
      { title: "Unsafe", url: "javascript:void(0)" },
    ]))
    mount()
    await screen.findByRole("link", { name: /Notes/ })
    expect(screen.getByRole("link", { name: /Renamed elsewhere/ })).toBeVisible()
    expect(posts()).toEqual([{ title: "Notes", url: "https://page.alook.ai/p/notes" }])
    expect(window.localStorage.getItem(storageKey)).toBeNull()
  })

  it("keeps the browser copy when moving it fails", async () => {
    window.localStorage.setItem(storageKey, JSON.stringify([{ title: "Notes", url: "https://page.alook.ai/p/notes" }]))
    failNextPost = 409
    mount()
    await screen.findByText("No pinned pages")
    expect(window.localStorage.getItem(storageKey)).toContain("notes")
  })

  it.each([
    "http://page.alook.ai/p/insecure",
    "//page.alook.ai/p/relative",
    "javascript:void(0)",
    "https://user:pass@page.alook.ai/p/credentialed",
    "https://alook.ai/c/preview",
  ])("rejects an unsupported link before saving %s", async (url) => {
    mount()
    await screen.findByText("No pinned pages")
    const dialog = await fillPinForm("Unsupported page", url)
    expect(dialog.getByRole("alert")).toHaveTextContent("starts with https://")
    expect(dialog.getByLabelText("Page link")).toBeInvalid()
    expect(posts()).toEqual([])
  })

  it("explains the limit and keeps the draft so it can be retried", async () => {
    mount()
    await screen.findByText("No pinned pages")
    failNextPost = 409
    const dialog = await fillPinForm("Sprint board", pageUrl)
    expect(await dialog.findByRole("alert")).toHaveTextContent("Unpin one first")
    expect(dialog.getByLabelText("Page link")).toHaveValue(pageUrl)
    fireEvent.click(dialog.getByRole("button", { name: "Pin page" }))
    await screen.findByRole("link", { name: /Sprint board/ })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })
})
