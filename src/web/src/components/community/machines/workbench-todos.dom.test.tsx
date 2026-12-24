import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { QueryClient } from "@tanstack/react-query"
import { COMMUNITY_BOT_ACTOR_HEADER, COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION, type CommunityTodo, type TodoUpdateRequest } from "@alook/shared"
import { SESSION_ACCOUNT_HEADER } from "@/lib/session-account"
import { CommunityTestProvider } from "@/test/community-owner-fixture"
import { fireEvent, render, screen, setupUser, waitFor, within } from "@/test/react-dom-harness"
import { WorkbenchTodos } from "./workbench-todos"

const botQuery = vi.hoisted(() => ({ useBots: vi.fn() }))
vi.mock("@/hooks/community/use-bots", () => botQuery)

const todoPath = "/api/community/todos"
const timestamp = "2026-12-22T09:10:00.000Z"
const account = "todo-test-owner"
const bots = [
  { id: "bot-fern", name: "Fern", machineId: "machine", isActive: true },
  { id: "bot-cedar", name: "Cedar", machineId: "machine", isActive: true },
  { id: "bot-fox", name: "Fox", machineId: "machine", isActive: false },
]

function todo(id: string, title: string, dueAt: string | null): CommunityTodo {
  return { id, title, dueAt, doneAt: null, createdAt: timestamp, updatedAt: timestamp }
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
  render(<CommunityTestProvider userId={account} client={client}><WorkbenchTodos /></CommunityTestProvider>)
  return api
}

beforeEach(() => {
  botQuery.useBots.mockReturnValue({ bots: bots.slice(0, 1), isPending: false, isError: false })
})

afterEach(() => vi.unstubAllGlobals())

describe("Workbench tasks and reminders", () => {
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
    await screen.findByText("No open tasks")
    await user.click(screen.getByRole("button", { name: "New task" }))
    const create = within(await screen.findByRole("dialog", { name: "New task" }))
    fireEvent.change(create.getByLabelText("Title"), { target: { value: "  Send the report  " } })
    fireEvent.change(create.getByLabelText(/Reminder time/), { target: { value: "2099-02-01T14:30" } })
    expect(create.getByRole("button", { name: "Add task" })).toBeDisabled()
    await user.click(create.getByRole("combobox", { name: "Bot" }))
    expect(screen.queryByRole("option", { name: "Fox" })).not.toBeInTheDocument()
    await user.click(await screen.findByRole("option", { name: "Cedar" }))
    await user.click(create.getByRole("button", { name: "Add task" }))

    const expectedDue = new Date("2099-02-01T14:30").toISOString()
    const createRequest = api.mock.calls.find(([, init]) => init.method === "POST")
    expect(createRequest?.[0]).toBe(todoPath)
    expect(JSON.parse(String(createRequest?.[1].body))).toEqual({ title: "Send the report", dueAt: expectedDue })
    const createHeaders = new Headers(createRequest?.[1].headers)
    expect(createHeaders.get(COMMUNITY_BOT_ACTOR_HEADER)).toBe("bot-cedar")
    expect(createHeaders.get(SESSION_ACCOUNT_HEADER)).toBe(account)

    const editButton = await screen.findByRole("button", { name: "Edit Send the report" })
    await user.click(editButton)
    const edit = within(await screen.findByRole("dialog", { name: "Edit task" }))
    expect(edit.getByLabelText(/Reminder time/)).toHaveValue("2099-02-01T14:30")
    await user.click(edit.getByRole("button", { name: "Clear" }))
    fireEvent.change(edit.getByLabelText("Title"), { target: { value: "Review the report" } })
    await user.click(edit.getByRole("button", { name: "Save changes" }))
    const complete = await screen.findByRole("button", { name: "Complete Review the report" })
    await user.click(complete)
    await screen.findByText("No open tasks")
    await user.click(screen.getByRole("button", { name: "Completed" }))
    await user.click(await screen.findByRole("button", { name: "Reopen Review the report" }))
    const reopen = within(await screen.findByRole("dialog", { name: "Reopen task" }))
    fireEvent.change(reopen.getByLabelText(/Reminder time/), { target: { value: "2099-02-02T14:30" } })
    await user.click(reopen.getByRole("button", { name: "Reopen task" }))
    await screen.findByText("No completed tasks")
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
    fireEvent.click(screen.getByRole("button", { name: "New task" }))
    const create = within(await screen.findByRole("dialog", { name: "New task" }))
    fireEvent.change(create.getByLabelText("Title"), { target: { value: "Call back" } })
    fireEvent.change(create.getByLabelText(/Reminder time/), { target: { value: "2099-02-01T09:30" } })
    fireEvent.click(create.getByRole("button", { name: "Add task" }))

    await screen.findByText("Task changes were saved. Reminder scheduling is unconfirmed.")
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    const retry = await screen.findByRole("button", { name: "Retry reminder" })
    await waitFor(() => expect(retry).toBeEnabled())
    fireEvent.click(retry)
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry reminder" })).not.toBeInTheDocument())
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
    fireEvent.click(screen.getByRole("button", { name: "New task" }))
    const create = within(await screen.findByRole("dialog", { name: "New task" }))
    fireEvent.change(create.getByLabelText("Title"), { target: { value: "Check supplies" } })
    fireEvent.click(create.getByRole("button", { name: "Add task" }))
    await create.findByRole("alert")
    expect(create.getByLabelText("Title")).toHaveValue("Check supplies")
    fireEvent.click(create.getByRole("button", { name: "Add task" }))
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
    fireEvent.click(await screen.findByRole("button", { name: "Load more tasks" }))
    await screen.findByText("Older completed task")
    expect(screen.getByText("Newest completed task")).toBeInTheDocument()
    expect(api.mock.lastCall?.[0]).toBe(`${todoPath}?completed=1&cursor=${encodeURIComponent(cursor)}`)
  })
})
