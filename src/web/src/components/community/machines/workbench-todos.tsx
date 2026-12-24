"use client"

import { useId, useRef, useState } from "react"
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query"
import { COMMUNITY_BOT_ACTOR_HEADER, type CommunityTodo, type TodoCreateRequest, type TodoUpdateRequest } from "@alook/shared"
import { Bell, CircleCheck, ClipboardCheck, Pencil, Plus, RotateCcw, Square } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { IconButton } from "@/components/ui/icon-button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { useConversationActivity } from "@/contexts/view-activity"
import { useBots } from "@/hooks/community/use-bots"
import { useCommunityMutationOrigin } from "@/hooks/community/community-origin"
import { useCommunityViewSource } from "@/hooks/community/use-community-view-source"
import { getErrorMessage } from "@/lib/api/client"
import { CommunityApiError, isAbortError } from "@/lib/errors"
import { EmptyState } from "../empty-state"

const todosPath = "/api/community/todos"
const control = "h-11 sm:h-9"
const rowAction = "size-11 max-sm:after:inset-y-0 sm:size-9"
const rowLayout = "flex min-h-14 items-center gap-2 px-2 py-1.5"

type TodoPage = { todos: CommunityTodo[]; nextCursor: string | null }
type TodoEditor = { kind: "create" } | { kind: "edit" | "reopen"; todo: CommunityTodo }
type TodoCommand =
  | { kind: "create"; botId: string; key: string; input: TodoCreateRequest }
  | { kind: "update"; id: string; input: TodoUpdateRequest }
  | { kind: "retry-reminder"; id: string }

function localDateTime(iso: string | null): string {
  if (!iso) return ""
  const date = new Date(iso)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function TaskEditor({ editor, pending, available, onClose, onSave }: {
  editor: TodoEditor
  pending: boolean
  available: boolean
  onClose: () => void
  onSave: (command: TodoCommand) => Promise<boolean>
}) {
  const titleId = useId()
  const timeId = useId()
  const botLabelId = useId()
  const originalTitle = editor.kind === "create" ? "" : editor.todo.title
  const originalTime = editor.kind === "edit" ? localDateTime(editor.todo.dueAt) : ""
  const [title, setTitle] = useState(originalTitle)
  const [time, setTime] = useState(originalTime)
  const [botId, setBotId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const attempt = useRef<{ input: string; key: string } | null>(null)
  const bots = useBots({ enabled: editor.kind === "create" })
  const botOptions = editor.kind === "create" ? bots.bots.filter((bot) => bot.isActive && bot.machineId).map((bot) => ({
    value: bot.id,
    label: bot.discriminator ? `${bot.name}#${bot.discriminator}` : bot.name,
  })) : []
  const chosenBot = botOptions.find((option) => option.value === botId)
    ?? (botId === null && botOptions.length === 1 ? botOptions[0] : undefined)
  const trimmedTitle = title.trim()
  const changed = editor.kind !== "edit" || trimmedTitle !== originalTitle || time !== originalTime
  const buttonLabel = editor.kind === "create" ? "Add task" : editor.kind === "reopen" ? "Reopen task" : "Save changes"

  return (
    <form className="grid min-w-0 gap-4" onSubmit={async (event) => {
      event.preventDefault()
      if (!available || pending || !trimmedTitle || !changed) return
      setError(null)

      const date = time ? new Date(time) : null
      if (date && (Number.isNaN(date.getTime()) || localDateTime(date.toISOString()) !== time)) {
        setError("Choose a valid reminder time in your local time zone.")
        return
      }
      const dueAt = date?.toISOString() ?? null
      try {
        let command: TodoCommand
        if (editor.kind === "create") {
          if (!chosenBot) return
          const input = { title: trimmedTitle, dueAt }
          const fingerprint = JSON.stringify([chosenBot.value, input])
          if (attempt.current?.input !== fingerprint) attempt.current = { input: fingerprint, key: crypto.randomUUID() }
          command = { kind: "create", botId: chosenBot.value, key: attempt.current.key, input }
        } else if (editor.kind === "reopen") {
          command = { kind: "update", id: editor.todo.id, input: dueAt ? { status: "open", dueAt } : { status: "open" } }
        } else {
          const input: TodoUpdateRequest = {}
          if (trimmedTitle !== originalTitle) input.title = trimmedTitle
          if (time !== originalTime) input.dueAt = dueAt
          command = { kind: "update", id: editor.todo.id, input }
        }
        if (await onSave(command)) onClose()
      } catch (cause) {
        if (!isAbortError(cause)) setError(getErrorMessage(cause, "Could not save the task. Try again."))
      }
    }}>
      <DialogHeader>
        <DialogTitle>{editor.kind === "create" ? "New task" : editor.kind === "reopen" ? "Reopen task" : "Edit task"}</DialogTitle>
        {editor.kind === "create" ? (
          <DialogDescription>Reminders go to the direct message with the selected bot.</DialogDescription>
        ) : editor.kind === "reopen" ? (
          <DialogDescription className="wrap-break-word">{originalTitle}</DialogDescription>
        ) : null}
      </DialogHeader>
      {editor.kind !== "reopen" ? (
        <div className="grid gap-2">
          <Label htmlFor={titleId}>Title</Label>
          <Input id={titleId} className={control} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={500} autoComplete="off" required disabled={pending} />
        </div>
      ) : null}
      {editor.kind === "create" ? (
        <div className="grid gap-2">
          <Label id={botLabelId}>Bot</Label>
          <Select items={botOptions} value={chosenBot?.value ?? null} onValueChange={setBotId} disabled={pending || botOptions.length === 0}>
            <SelectTrigger className="w-full data-[size=default]:h-11 sm:data-[size=default]:h-9" aria-labelledby={botLabelId}>
              <SelectValue placeholder={bots.isPending ? "Loading bots…" : "Select a bot"} />
            </SelectTrigger>
            <SelectContent>
              {botOptions.map((bot) => <SelectItem className="min-h-11 sm:min-h-9" key={bot.value} value={bot.value}>{bot.label}</SelectItem>)}
            </SelectContent>
          </Select>
          {bots.isError ? (
            <div className="flex flex-wrap items-center gap-2 text-sm text-destructive">
              <p role="alert">Could not load bots.</p>
              <Button className={control} type="button" variant="outline" disabled={bots.isFetching} onClick={() => { void bots.refetch() }}>Retry</Button>
            </div>
          ) : !bots.isPending && botOptions.length === 0 ? (
            <p className="text-sm text-muted-foreground">Activate a bot in My Bots to add a task.</p>
          ) : null}
        </div>
      ) : null}
      {editor.kind !== "edit" || !editor.todo.doneAt ? (
        <div className="grid gap-2">
          <Label htmlFor={timeId}>Reminder time <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <div className="flex min-w-0 items-center gap-2">
            <Input id={timeId} className={control} type="datetime-local" value={time} onChange={(event) => setTime(event.target.value)} disabled={pending} />
            {time ? <Button className={control} type="button" variant="ghost" disabled={pending} onClick={() => setTime("")}>Clear</Button> : null}
          </div>
        </div>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <DialogFooter>
        <Button className={control} type="button" variant="ghost" disabled={pending} onClick={onClose}>Cancel</Button>
        <Button className={control} type="submit" disabled={!available || pending || !trimmedTitle || !changed || (editor.kind === "create" && !chosenBot)}>
          {pending ? "Saving…" : buttonLabel}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function WorkbenchTodos() {
  const client = useQueryClient()
  const origin = useCommunityMutationOrigin()
  const view = useCommunityViewSource("workbench-todos")
  const active = useConversationActivity()
  const [completed, setCompleted] = useState(false)
  const [editor, setEditor] = useState<TodoEditor | null>(null)
  const [rowError, setRowError] = useState<string | null>(null)
  const [reminderWarnings, setReminderWarnings] = useState(() => new Set<string>())
  const canRequest = active && view.online
  const queryKey = ["workbench-todos", origin.registry?.accountId] as const
  const writeKey = [...queryKey, "write"]
  const list = useInfiniteQuery({
    queryKey: [...queryKey, completed],
    enabled: canRequest,
    retry: false,
    initialPageParam: null as string | null,
    getNextPageParam: (page: TodoPage) => page.nextCursor ?? undefined,
    queryFn: ({ pageParam, signal }) => {
      const search = new URLSearchParams()
      if (completed) search.set("completed", "1")
      if (pageParam) search.set("cursor", pageParam)
      const query = search.toString()
      return origin.fetch<TodoPage>(query ? `${todosPath}?${query}` : todosPath, { signal })
    },
  })
  const mutation = useMutation({
    mutationKey: writeKey,
    gcTime: 0,
    retry: false,
    mutationFn: async ({ command, token, assert }: {
      command: TodoCommand
      token: ReturnType<typeof origin.begin>["token"]
      assert: ReturnType<typeof view.capture>
    }) => {
      const create = command.kind === "create"
      const retry = command.kind === "retry-reminder"
      const path = create ? todosPath : `${todosPath}/${encodeURIComponent(command.id)}`
      try {
        const { todo } = await origin.request<{ todo: CommunityTodo }>(token, retry ? `${path}/retry-reminder` : path, {
          method: command.kind === "update" ? "PATCH" : "POST",
          headers: create ? { [COMMUNITY_BOT_ACTOR_HEADER]: command.botId, "Idempotency-Key": command.key } : undefined,
          body: retry ? undefined : JSON.stringify(command.input),
          signal: assert.signal,
          assertActive: assert,
        })
        return { id: todo.id, reminderUnconfirmed: false }
      } catch (error) {
        if (error instanceof CommunityApiError && error.status === 503 && error.details?.[0] === "TODO_REMINDER_UNCONFIRMED" && error.details[1]) {
          return { id: error.details[1], reminderUnconfirmed: true }
        }
        throw error
      }
    },
  })
  const refresh = () => { void list.refetch() }
  const disabled = !canRequest || mutation.isPending
  const rowDisabled = disabled || list.isFetching
  const data = view.online ? list.data : undefined
  const todos = data?.pages.flatMap((page) => page.todos) ?? []
  const closeEditor = () => setEditor(null)

  async function save(command: TodoCommand) {
    if (client.isMutating({ mutationKey: writeKey, exact: true }) > 0) return false
    const assert = view.tryCapture()
    if (!assert) return false
    setRowError(null)
    const result = await mutation.mutateAsync({ command, assert, token: origin.begin().token })
    assert()
    if (command.kind !== "update" || command.input.dueAt !== undefined || command.input.status) {
      setReminderWarnings((current) => {
        const next = new Set(current)
        if (result.reminderUnconfirmed) next.add(result.id)
        else next.delete(result.id)
        return next
      })
    }
    if (command.kind === "create") setCompleted(false)
    void client.invalidateQueries({ queryKey })
    return true
  }

  async function runRowCommand(command: TodoCommand) {
    try {
      await save(command)
    } catch (error) {
      if (!isAbortError(error)) setRowError(getErrorMessage(error, "Could not update the task. Try again."))
    }
  }

  return (
    <section className="grid min-w-0 gap-4" aria-label="Tasks" data-testid="workbench-todos">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Task status" className="flex gap-0.5 rounded-lg bg-muted p-0.5">
          <Button className={control} variant={completed ? "ghost" : "outline"} aria-pressed={!completed} onClick={() => setCompleted(false)}>Open</Button>
          <Button className={control} variant={completed ? "outline" : "ghost"} aria-pressed={completed} onClick={() => setCompleted(true)}>Completed</Button>
        </div>
        <Button className={control} disabled={disabled} onClick={() => setEditor({ kind: "create" })}>
          <Plus aria-hidden="true" /> New task
        </Button>
      </div>
      {rowError ? <p role="alert" className="text-sm text-destructive">{rowError}</p> : null}
      {reminderWarnings.size ? <p role="alert" className="rounded-lg bg-muted px-3 py-2 text-sm">Task changes were saved. Reminder scheduling is unconfirmed.</p> : null}
      {!view.online ? <p className="text-sm text-muted-foreground">Connect to your account to load tasks.</p> : null}
      {list.isError && !list.isFetchNextPageError ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          <p role="alert">Could not load tasks.</p>
          <Button className={control} variant="outline" onClick={refresh} disabled={list.isFetching}>Retry</Button>
        </div>
      ) : null}
      {view.online && list.isPending ? (
        <div role="status" aria-label="Loading tasks" className="divide-y divide-border rounded-lg border">
          {[0, 1, 2].map((row) => (
            <div key={row} className={rowLayout}>
              <Skeleton className="mx-3 size-4 rounded-sm" />
              <div className="grid flex-1 gap-1.5"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3 w-28 max-w-full" /></div>
            </div>
          ))}
        </div>
      ) : null}
      {data && todos.length === 0 ? (
        <div className="flex min-h-42">
          <EmptyState compact icon={ClipboardCheck} label={completed ? "No completed tasks" : "No open tasks"} description={completed ? undefined : "Add a task and set a reminder when you need one."} />
        </div>
      ) : null}
      {todos.length > 0 ? (
        <ul className="divide-y divide-border rounded-lg border">
          {todos.map((todo) => {
            const time = todo.doneAt ?? todo.dueAt
            return (
              <li key={todo.id} className={rowLayout}>
                <IconButton
                  className={rowAction}
                  variant="ghost"
                  tooltip={todo.doneAt ? "Reopen task" : "Complete task"}
                  aria-label={`${todo.doneAt ? "Reopen" : "Complete"} ${todo.title}`}
                  disabled={rowDisabled}
                  onClick={() => {
                    if (todo.doneAt) setEditor({ kind: "reopen", todo })
                    else void runRowCommand({ kind: "update", id: todo.id, input: { status: "done" } })
                  }}
                >
                  {todo.doneAt ? <RotateCcw aria-hidden="true" /> : <Square aria-hidden="true" />}
                </IconButton>
                <div className="min-w-0 flex-1">
                  <p className="wrap-break-word text-sm font-medium">{todo.title}</p>
                  {time ? (
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      {todo.doneAt ? <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" /> : <Bell className="size-3.5 shrink-0" aria-hidden="true" />}
                      <span>{todo.doneAt ? "Completed" : "Reminder"} <time dateTime={time}>{new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time></span>
                    </p>
                  ) : null}
                  {reminderWarnings.has(todo.id) ? (
                    <Button variant="outline" className={control} disabled={rowDisabled} onClick={() => { void runRowCommand({ kind: "retry-reminder", id: todo.id }) }}>
                      Retry reminder
                    </Button>
                  ) : null}
                </div>
                <IconButton variant="ghost" className={rowAction} tooltip="Edit task" aria-label={`Edit ${todo.title}`} disabled={rowDisabled} onClick={() => setEditor({ kind: "edit", todo })}>
                  <Pencil aria-hidden="true" />
                </IconButton>
              </li>
            )
          })}
        </ul>
      ) : null}
      {data && list.hasNextPage ? (
        <Button className={`${control} justify-self-center`} variant="outline" disabled={list.isFetching || !canRequest} onClick={() => { void list.fetchNextPage() }}>
          {list.isFetchingNextPage ? "Loading…" : list.isFetchNextPageError ? "Retry loading more" : "Load more tasks"}
        </Button>
      ) : null}
      <Dialog open={view.online && editor !== null} onOpenChange={(open) => { if (!open && !mutation.isPending) closeEditor() }}>
        <DialogContent showCloseButton={false} data-testid="workbench-todo-editor">
          {editor ? <TaskEditor editor={editor} pending={mutation.isPending} available={canRequest} onClose={closeEditor} onSave={save} /> : null}
        </DialogContent>
      </Dialog>
    </section>
  )
}
