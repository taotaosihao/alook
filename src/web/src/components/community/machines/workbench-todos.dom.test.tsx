import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { QueryClient } from "@tanstack/react-query"
import { COMMUNITY_BOT_ACTOR_HEADER, COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION, type CommunityTodo, type TodoUpdateRequest } from "@alook/shared"
import { SESSION_ACCOUNT_HEADER } from "@/lib/session-account"
import { CommunityTestProvider } from "@/test/community-owner-fixture"
import { fireEvent, render, screen, setupUser, waitFor, within } from "@/test/react-dom-harness"
import { toast } from "sonner"
import { WorkbenchTodos } from "./workbench-todos"

const botQuery = vi.hoisted(() => ({ useBots: vi.fn() }))
vi.mock("@/hooks/community/use-bots", () => botQuery)
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const todoPath = "/api/community/todos"
const timestamp = "2026-12-22T09:10:00.000Z"
const account = "todo-test-owner"
const bots = [
  { id: "bot-fern", name: "Fern", machineId: "machine", isActive: true },
  { id: "bot-cedar", name: "Cedar", machineId: "machine", isActive: true },
  { id: "bot-fox", name: "Fox", machineId: "machine", isActive: false },
]

function todo(id: string, title: string, dueAt: string | null): CommunityTodo {
  return { id, title, dueAt, doneAt: null, createdAt: timestamp, updatedAt: timestamp, remindedAt: null }
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { [COMMUNITY_CONTRACT_HEADER]: String(COMMUNITY_CONTRACT_VERSION) } })
}

function taskList(todos: CommunityTodo[], nextCursor: string | null = null): Response {
  return json({ todos, nextCursor })
}

function workbench(handle: (path: string, init: RequestInit) => Response | Promise<Response>) {
  const api = vi.fn(handle)
  vi.stubGlobal("fetch", api)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = () => <CommunityTestProvider userId={account} client={client}><WorkbenchTodos /></CommunityTestProvider>
  const view = render(ui())
  return Object.assign(api, { remount: () => { view.unmount(); render(ui()) } })
}

beforeEach(() => {
  botQuery.useBots.mockReturnValue({ bots: bots.slice(0, 1), isPending: false, isError: false })
})

afterEach(() => vi.unstubAllGlobals())

describe("To-dos", () => {
  it("uses the chosen owned bot and updates the reminder through completion and reopening", async () => {
    botQuery.useBots.mockReturnValue({ bots, isPending: false, isError: false })
    let saved: CommunityTodo | undefined
    const api = workbench((path, init) => {
      if (init.method === "POST") {
        const { title, dueAt } = JSON.parse(String(init.body)) as { title: string; dueAt: string | null }
        saved = todo("todo-workbench", title, dueAt)
        return json({ todo: saved }, 201)
      }
      if (init.method === "PATCH") {
        if (!saved) throw new Error("Expected a saved task")
        const { status, ...fields } = JSON.parse(String(init.body)) as TodoUpdateRequest
        saved = { ...saved, ...fields, doneAt: status === "done" ? timestamp : status === "open" ? null : saved.doneAt }
        return json({ todo: saved })
      }
      return taskList(saved && Boolean(saved.doneAt) === path.includes("completed=1") ? [saved] : [])
    })
    const user = setupUser()
    await screen.findByText("Nothing to do")
    await user.click(screen.getByRole("button", { name: "New to-do" }))
    const create = within(await screen.findByRole("dialog", { name: "New to-do" }))
    fireEvent.change(create.getByLabelText("Title"), { target: { value: "  Send the report  " } })
    fireEvent.change(create.getByLabelText(/Reminder time/), { target: { value: "2099-02-01T14:30" } })
    expect(create.getByRole("button", { name: "Add to-do" })).toBeDisabled()
    await user.click(create.getByRole("combobox", { name: "Reminder from" }))
    expect(screen.queryByRole("option", { name: "Fox" })).not.toBeInTheDocument()
    await user.click(await screen.findByRole("option", { name: "Cedar" }))
    await user.click(create.getByRole("button", { name: "Add to-do" }))

    const expectedDue = new Date("2099-02-01T14:30").toISOString()
    const createRequest = api.mock.calls.find(([, init]) => init.method === "POST")
    expect(createRequest?.[0]).toBe(todoPath)
    expect(JSON.parse(String(createRequest?.[1].body))).toEqual({ title: "Send the report", dueAt: expectedDue })
    const createHeaders = new Headers(createRequest?.[1].headers)
    expect(createHeaders.get(COMMUNITY_BOT_ACTOR_HEADER)).toBe("bot-cedar")
    expect(createHeaders.get(SESSION_ACCOUNT_HEADER)).toBe(account)

    const editButton = await screen.findByRole("button", { name: "Edit Send the report" })
    await user.click(editButton)
    const edit = within(await screen.findByRole("dialog", { name: "Edit to-do" }))
    expect(edit.getByLabelText(/Reminder time/)).toHaveValue("2099-02-01T14:30")
    await user.click(edit.getByRole("button", { name: "Clear" }))
    fireEvent.change(edit.getByLabelText("Title"), { target: { value: "Review the report" } })
    await user.click(edit.getByRole("button", { name: "Save changes" }))
    const complete = await screen.findByRole("button", { name: "Complete Review the report" })
    await user.click(complete)
    await screen.findByText("Nothing to do")
    await user.click(screen.getByRole("button", { name: "Completed" }))
    await user.click(await screen.findByRole("button", { name: "Reopen Review the report" }))
    const reopen = within(await screen.findByRole("dialog", { name: "Reopen to-do" }))
    fireEvent.change(reopen.getByLabelText(/Reminder time/), { target: { value: "2099-02-02T14:30" } })
    await user.click(reopen.getByRole("button", { name: "Reopen to-do" }))
    await screen.findByText("No completed to-dos")
    await user.click(screen.getByRole("button", { name: "Open" }))
    await screen.findByRole("button", { name: "Complete Review the report" })
    const edits = api.mock.calls.filter(([, init]) => init.method === "PATCH")
    expect(edits.map(([path, init]) => [path, JSON.parse(String(init.body))])).toEqual([
      [`${todoPath}/todo-workbench`, { title: "Review the report", dueAt: null }],
      [`${todoPath}/todo-workbench`, { status: "done" }],
      [`${todoPath}/todo-workbench`, { status: "open", dueAt: new Date("2099-02-02T14:30").toISOString() }],
    ])
    expect(edits.every(([, init]) => !new Headers(init.headers).has(COMMUNITY_BOT_ACTOR_HEADER))).toBe(true)
  })

  it("shows the saved task after an unconfirmed alarm and retries it without creating a duplicate", async () => {
    let saved: CommunityTodo | undefined
    const due = new Date("2099-02-01T09:30").toISOString()
    const api = workbench((path, init) => {
      if (path === todoPath && init.method === "POST") {
        saved = todo("todo-saved", "Call back", due)
        return json({ contractVersion: COMMUNITY_CONTRACT_VERSION, error: {
          code: "temporarily_unavailable", retryable: true, message: "Todo saved, but reminder scheduling is unconfirmed",
          details: ["TODO_REMINDER_UNCONFIRMED", saved.id],
        } }, 503)
      }
      if (path === `${todoPath}/todo-saved/retry-reminder` && init.method === "POST") return json({ todo: saved })
      return taskList(saved ? [saved] : [])
    })
    fireEvent.click(screen.getByRole("button", { name: "New to-do" }))
    const create = within(await screen.findByRole("dialog", { name: "New to-do" }))
    fireEvent.change(create.getByLabelText("Title"), { target: { value: "Call back" } })
    fireEvent.change(create.getByLabelText(/Reminder time/), { target: { value: "2099-02-01T09:30" } })
    fireEvent.click(create.getByRole("button", { name: "Add to-do" }))

    await screen.findByText("Saved, but the reminder may not arrive.")
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    const retry = await screen.findByRole("button", { name: "Set reminder again" })
    await waitFor(() => expect(retry).toBeEnabled())
    fireEvent.click(retry)
    await waitFor(() => expect(screen.queryByRole("button", { name: "Set reminder again" })).not.toBeInTheDocument())
    const writes = api.mock.calls.filter(([, init]) => init.method)
    expect(writes.map(([path, init]) => [path, init.method])).toEqual([[todoPath, "POST"], [`${todoPath}/todo-saved/retry-reminder`, "POST"]])
    expect(writes[1]?.[1].body).toBeUndefined()
    expect(screen.getByText("Call back")).toBeInTheDocument()
  })

  it("keeps the draft and the same creation key when the response is lost", async () => {
    let saved: CommunityTodo | undefined
    const api = workbench((_path, init) => {
      if (init.method === "POST") {
        if (saved) return json({ todo: saved }, 201)
        saved = todo("todo-replayed", "Check supplies", null)
        throw new TypeError("Connection closed")
      }
      return taskList(saved ? [saved] : [])
    })
    fireEvent.click(screen.getByRole("button", { name: "New to-do" }))
    const create = within(await screen.findByRole("dialog", { name: "New to-do" }))
    fireEvent.change(create.getByLabelText("Title"), { target: { value: "Check supplies" } })
    fireEvent.click(create.getByRole("button", { name: "Add to-do" }))
    await create.findByRole("alert")
    expect(create.getByLabelText("Title")).toHaveValue("Check supplies")
    fireEvent.click(create.getByRole("button", { name: "Add to-do" }))
    await screen.findByText("Check supplies")
    const attempts = api.mock.calls.filter(([, init]) => init.method === "POST")
    expect(attempts).toHaveLength(2)
    const [first, second] = attempts.map(([, init]) => new Headers(init.headers).get("Idempotency-Key"))
    expect(first).toBeTruthy()
    expect(second).toBe(first)
  })

  it("keeps the completed filter when loading a later page", async () => {
    const cursor = "123|todo_first"
    const completed = { ...todo("todo_first", "Newest completed task", null), doneAt: timestamp }
    const older = { ...todo("todo_second", "Older completed task", null), doneAt: timestamp }
    const api = workbench((path) => {
      if (path === todoPath) return taskList([])
      return path.includes("cursor=") ? taskList([older]) : taskList([completed], cursor)
    })
    fireEvent.click(screen.getByRole("button", { name: "Completed" }))
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }))
    await screen.findByText("Older completed task")
    expect(screen.getByText("Newest completed task")).toBeInTheDocument()
    expect(api.mock.lastCall?.[0]).toBe(`${todoPath}?completed=1&cursor=${encodeURIComponent(cursor)}`)
  })

  it("undoes a completion with its original reminder", async () => {
    const due = "2099-02-01T09:30:00.000Z"
    let saved: CommunityTodo = todo("todo-undo", "Water plants", due)
    const api = workbench((path, init) => {
      if (init.method === "PATCH") {
        const { status, ...fields } = JSON.parse(String(init.body)) as TodoUpdateRequest
        saved = { ...saved, dueAt: null, ...fields, doneAt: status === "done" ? timestamp : null }
        return json({ todo: saved })
      }
      return taskList(Boolean(saved.doneAt) === path.includes("completed=1") ? [saved] : [])
    })
    fireEvent.click(await screen.findByRole("button", { name: "Complete Water plants" }))
    await screen.findByText("Nothing to do")
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    const options = vi.mocked(toast.success).mock.lastCall?.[1] as unknown as { action: { onClick: () => void } }
    options.action.onClick()
    await screen.findByRole("button", { name: "Complete Water plants" })
    const undo = api.mock.calls.filter(([, init]) => init.method === "PATCH").at(-1)
    expect(JSON.parse(String(undo?.[1].body))).toEqual({ status: "open", dueAt: due })
  })

  it("deletes only after confirmation and leaves other to-dos usable meanwhile", async () => {
    let rows = [todo("todo-a", "Old note", null), todo("todo-b", "Keep me", null)]
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const api = workbench(async (path, init) => {
      if (init.method === "DELETE") {
        await held
        rows = rows.filter((row) => !path.endsWith(row.id))
        return json({ ok: true })
      }
      return taskList(rows)
    })
    fireEvent.click(await screen.findByRole("button", { name: "Delete Old note" }))
    const dialog = within(await screen.findByRole("alertdialog"))
    expect(api.mock.calls.some(([, init]) => init.method === "DELETE")).toBe(false)
    fireEvent.click(dialog.getByRole("button", { name: "Delete to-do" }))
    await waitFor(() => expect(api.mock.calls.some(([path, init]) => init.method === "DELETE" && path === `${todoPath}/todo-a`)).toBe(true))
    expect(screen.getByRole("button", { name: "Complete Old note", hidden: true })).toBeDisabled()
    expect(screen.getByRole("button", { name: "Complete Keep me", hidden: true })).toBeEnabled()
    release()
    await waitFor(() => expect(screen.queryByText("Old note")).not.toBeInTheDocument())
    expect(screen.getByText("Keep me")).toBeInTheDocument()
  })

  it("keeps warning about reminders that were never sent, including after leaving the page", async () => {
    const overdue = todo("todo-late", "Pay rent", "2026-01-01T00:00:00.000Z")
    const sent = { ...todo("todo-sent", "Call home", "2026-01-01T00:00:00.000Z"), remindedAt: "2026-01-01T00:00:01.000Z" }
    const api = workbench(() => taskList([overdue, sent]))
    expect(await screen.findAllByText("Saved, but the reminder may not arrive.")).toHaveLength(1)
    expect(screen.getByText(/^Reminded /)).toBeInTheDocument()
    api.remount()
    expect(await screen.findAllByText("Saved, but the reminder may not arrive.")).toHaveLength(1)
  })
})
