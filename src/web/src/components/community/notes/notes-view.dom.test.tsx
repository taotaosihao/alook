import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { QueryClient } from "@tanstack/react-query"
import { COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION, type NoteDetail } from "@alook/shared"
import { CommunityTestProvider } from "@/test/community-owner-fixture"
import { fireEvent, render, screen, waitFor, within } from "@/test/react-dom-harness"
import { NotesView } from "./notes-view"

const botQuery = vi.hoisted(() => ({ useBots: vi.fn() }))
vi.mock("@/hooks/community/use-bots", () => botQuery)
const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }))
vi.mock("next/navigation", async (original) => ({ ...await original<typeof import("next/navigation")>(), useRouter: () => navigation }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const root = "/api/community/notes"
const base: NoteDetail = {
  id: "note_1", kind: "bookmark", state: "ready", title: "面馆", excerpt: "- 营业到 22:00", content: "- 营业到 22:00", original: "这家店不错", tags: ["吃"],
  sourceTitle: "地图", sourceUrl: "https://example.com/shop", archived: false, botId: "bot", message: { channelId: "dm", seq: 3 },
  createdAt: "2026-12-27T09:00:00.000Z", updatedAt: "2026-12-27T09:00:00.000Z",
}
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { [COMMUNITY_CONTRACT_HEADER]: String(COMMUNITY_CONTRACT_VERSION) } })

function setup(initial: NoteDetail[], transcribers: object[] = []) {
  let notes = initial
  const api = vi.fn((path: string, init: RequestInit = {}) => {
    const url = new URL(path, "https://alook.test")
    if (url.pathname === "/api/community/default-bot") return json({ botId: null })
    if (url.pathname === "/api/community/meetings/setup") return json({ transcribers })
    if (url.pathname === "/api/community/meetings") return json({ meetings: [{ id: "m1", title: "周会", state: "ended", botId: "bot", createdAt: base.createdAt }], nextCursor: null })
    const id = url.pathname.slice(root.length + 1)
    const method = init.method ?? "GET"
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
    if (method === "POST" && id === "capture") {
      const note: NoteDetail = { ...base, id: "note_new", state: "organizing", title: "", content: "", excerpt: String(body.text), original: String(body.text), tags: [], sourceUrl: null }
      notes = [note, ...notes]
      return json({ note }, 201)
    }
    if (method === "PATCH") {
      notes = notes.map((note) => note.id === id ? { ...note, ...body } as NoteDetail : note)
      return json({ note: notes.find((note) => note.id === id) })
    }
    if (method === "DELETE") { notes = notes.filter((note) => note.id !== id); return json({ ok: true }) }
    if (method === "POST") return json({ note: notes[0] })
    if (id === "tags") return json({ tags: [{ tag: "吃", count: 1 }] })
    if (id) return json({ note: notes.find((note) => note.id === id) })
    const archived = url.searchParams.get("view") === "archived"
    const query = url.searchParams.get("q") ?? ""
    return json({ notes: notes.filter((note) => note.archived === archived && `${note.title}${note.excerpt}`.includes(query)), nextCursor: null })
  })
  vi.stubGlobal("fetch", api)
  render(<CommunityTestProvider userId="owner" client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><NotesView /></CommunityTestProvider>)
  return { writes: () => api.mock.calls.filter(([, init]) => init?.method).map(([path, init]) => [init!.method, path, init!.body ? JSON.parse(String(init!.body)) : undefined]), api }
}

beforeEach(() => { botQuery.useBots.mockReturnValue({ bots: [{ id: "bot", name: "Fern", machineId: "m", isActive: true }], isPending: false, isError: false }) })
afterEach(() => vi.unstubAllGlobals())

it("hands new text to a bot and shows it as being organized", async () => {
  const { writes } = setup([])
  await screen.findByText("No notes yet")
  fireEvent.click(screen.getByRole("button", { name: "New note" }))
  const dialog = within(await screen.findByRole("dialog", { name: "New note" }))
  fireEvent.change(dialog.getByLabelText("Content"), { target: { value: "买牛奶" } })
  fireEvent.click(dialog.getByRole("button", { name: "Send to bot" }))
  expect(await screen.findByText("Organizing…")).toBeInTheDocument()
  expect(writes()).toEqual([["POST", `${root}/capture`, { botId: "bot", text: "买牛奶" }]])
})

it("opens, edits and archives a note", async () => {
  const { writes } = setup([base])
  fireEvent.click(await screen.findByRole("button", { name: /面馆/ }))
  let dialog = within(await screen.findByTestId("note-detail"))
  expect(await dialog.findByRole("button", { name: "Open source" })).toHaveAttribute("href", "https://example.com/shop")
  expect(dialog.queryByText("这家店不错")).not.toBeInTheDocument()
  fireEvent.click(dialog.getByRole("button", { name: "Show original" }))
  expect(dialog.getByText("这家店不错")).toBeInTheDocument()
  fireEvent.click(dialog.getByRole("button", { name: "Edit note" }))
  dialog = within(screen.getByTestId("note-detail"))
  fireEvent.change(dialog.getByLabelText("Title"), { target: { value: "兰州面馆" } })
  fireEvent.change(dialog.getByLabelText("Tags"), { target: { value: "吃 #附近，吃" } })
  fireEvent.click(dialog.getByRole("button", { name: "Save changes" }))
  fireEvent.click(await dialog.findByRole("button", { name: "Archive" }))
  await screen.findByText("No notes yet")
  expect(writes()).toEqual([
    ["PATCH", `${root}/note_1`, { title: "兰州面馆", content: "- 营业到 22:00", kind: "bookmark", tags: ["吃", "附近"] }],
    ["PATCH", `${root}/note_1`, { archived: true }],
  ])
})

it("searches and filters by tag, and deletes only after confirming", async () => {
  const { api, writes } = setup([base])
  fireEvent.change(await screen.findByRole("searchbox", { name: "Search notes" }), { target: { value: "没有" } })
  await screen.findByText("Nothing found")
  fireEvent.change(screen.getByRole("searchbox", { name: "Search notes" }), { target: { value: "" } })
  fireEvent.click(await screen.findByRole("button", { name: /^#吃/ }))
  await waitFor(() => expect(api.mock.calls.some(([path]) => path.includes(`tag=${encodeURIComponent("吃")}`))).toBe(true))
  fireEvent.click(await screen.findByRole("button", { name: /面馆/ }))
  fireEvent.click(await within(await screen.findByTestId("note-detail")).findByRole("button", { name: "Delete" }))
  expect(writes()).toEqual([])
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }))
  await waitFor(() => expect(writes()).toEqual([["DELETE", `${root}/note_1`, undefined]]))
})

it("lists meetings beside the notes once a transcription service is set up", async () => {
  setup([base], [{ id: "a", model: "", host: "a.example", live: true, speakers: true }])
  fireEvent.click(await screen.findByRole("button", { name: "Meetings" }))
  await screen.findByRole("button", { name: /周会/ })
  expect(screen.queryByRole("button", { name: /面馆/ })).toBeNull()
  expect(screen.queryByRole("searchbox")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "All" }))
  await screen.findByRole("button", { name: /面馆/ })
})

it("asks a bot for the note that all bots read, and lets the owner turn it on and off", async () => {
  const { writes } = setup([{ ...base, title: "共享记忆", tags: ["吃"] }])
  fireEvent.click(await screen.findByRole("button", { name: "Shared memory" }))
  const dialog = within(await screen.findByRole("dialog", { name: "Shared memory" }))
  fireEvent.click(dialog.getByRole("button", { name: "Ask the bot" }))
  await waitFor(() => expect(writes()).toEqual([["POST", `${root}/shared-memory`, { botId: "bot" }]]))
  fireEvent.click(await screen.findByRole("button", { name: /^共享记忆/ }))
  const note = within(await screen.findByTestId("note-detail"))
  fireEvent.click(await note.findByRole("button", { name: "Use shared memory", pressed: false }))
  fireEvent.click(await note.findByRole("button", { name: "Use shared memory", pressed: true }))
  await note.findByRole("button", { name: "Use shared memory", pressed: false })
  expect(writes().slice(1)).toEqual([
    ["PATCH", `${root}/note_1`, { tags: ["吃", "共享记忆"] }],
    ["PATCH", `${root}/note_1`, { tags: ["吃"] }],
  ])
})
