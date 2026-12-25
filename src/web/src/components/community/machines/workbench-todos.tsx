"use client"

import { useId, useRef, useState } from "react"
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query"
import { toast } from "sonner"
import { COMMUNITY_BOT_ACTOR_HEADER, type CommunityTodo, type TodoCreateRequest, type TodoUpdateRequest } from "@alook/shared"
import { Bell, CircleCheck, ClipboardCheck, Pencil, Plus, RotateCcw, Square, Trash2 } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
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
import { CommunityApiError, isAbortError } from "@/lib/errors"
import { useT, currentDateLocale } from "@/lib/i18n"
import { EmptyState } from "../empty-state"

const todosPath = "/api/community/todos"
const control = "h-11 sm:h-9"
const rowAction = "size-11 max-sm:after:inset-y-0 sm:size-9"
const OVERDUE_GRACE_MS = 2 * 60_000
const rowLayout = "flex min-h-14 items-center gap-2 px-2 py-1.5"

type TodoPage = { todos: CommunityTodo[]; nextCursor: string | null }
type TodoEditor = { kind: "create" } | { kind: "edit" | "reopen"; todo: CommunityTodo }
type TodoCommand =
  | { kind: "create"; botId: string; key: string; input: TodoCreateRequest }
  | { kind: "update"; id: string; input: TodoUpdateRequest }
  | { kind: "retry-reminder"; id: string }
  | { kind: "delete"; id: string }

const dateTime = (iso: string) => new Date(iso).toLocaleString(currentDateLocale(), { dateStyle: "medium", timeStyle: "short" })
const noWarnings: string[] = []

/** Reopening without a time drops an unsent reminder, so an upcoming one is sent back. */
function reopenRequest(todo: CommunityTodo): TodoUpdateRequest {
  const upcoming = todo.dueAt !== null && Date.parse(todo.dueAt) > Date.now()
  return upcoming ? { status: "open", dueAt: todo.dueAt } : { status: "open" }
}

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
  const t = useT()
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
  const buttonLabel = t(editor.kind === "create" ? "todos.add" : editor.kind === "reopen" ? "todos.reopen" : "todos.saveChanges")

  return (
    <form className="grid min-w-0 gap-4" onSubmit={async (event) => {
      event.preventDefault()
      if (!available || pending || !trimmedTitle || !changed) return
      setError(null)

      const date = time ? new Date(time) : null
      if (date && (Number.isNaN(date.getTime()) || localDateTime(date.toISOString()) !== time)) {
        setError(t("todos.timeInvalid"))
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
        if (!isAbortError(cause)) setError(t("todos.saveError"))
      }
    }}>
      <DialogHeader>
        <DialogTitle>{t(editor.kind === "create" ? "todos.new" : editor.kind === "reopen" ? "todos.reopen" : "todos.edit")}</DialogTitle>
        {editor.kind === "create" ? (
          <DialogDescription>{t("todos.newDesc")}</DialogDescription>
        ) : editor.kind === "reopen" ? (
          <DialogDescription className="wrap-break-word">{originalTitle}</DialogDescription>
        ) : null}
      </DialogHeader>
      {editor.kind !== "reopen" ? (
        <div className="grid gap-2">
          <Label htmlFor={titleId}>{t("todos.name")}</Label>
          <Input id={titleId} className={control} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={500} autoComplete="off" required disabled={pending} />
        </div>
      ) : null}
      {editor.kind === "create" ? (
        <div className="grid gap-2">
          <Label id={botLabelId}>{t("todos.bot")}</Label>
          <Select items={botOptions} value={chosenBot?.value ?? null} onValueChange={setBotId} disabled={pending || botOptions.length === 0}>
            <SelectTrigger className="w-full data-[size=default]:h-11 sm:data-[size=default]:h-9" aria-labelledby={botLabelId}>
              <SelectValue placeholder={t(bots.isPending ? "todos.botLoading" : "todos.botPlaceholder")} />
            </SelectTrigger>
            <SelectContent>
              {botOptions.map((bot) => <SelectItem className="min-h-11 sm:min-h-9" key={bot.value} value={bot.value}>{bot.label}</SelectItem>)}
            </SelectContent>
          </Select>
          {bots.isError ? (
            <div className="flex flex-wrap items-center gap-2 text-sm text-destructive">
              <p role="alert">{t("todos.botError")}</p>
              <Button className={control} type="button" variant="outline" disabled={bots.isFetching} onClick={() => { void bots.refetch() }}>{t("todos.retry")}</Button>
            </div>
          ) : !bots.isPending && botOptions.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("todos.botNone")}</p>
          ) : null}
        </div>
      ) : null}
      {editor.kind !== "edit" || !editor.todo.doneAt ? (
        <div className="grid gap-2">
          <Label htmlFor={timeId}>{t("todos.time")} <span className="font-normal text-muted-foreground">{t("todos.optional")}</span></Label>
          <div className="flex min-w-0 items-center gap-2">
            <Input id={timeId} className={control} type="datetime-local" value={time} onChange={(event) => setTime(event.target.value)} disabled={pending} />
            {time ? <Button className={control} type="button" variant="ghost" disabled={pending} onClick={() => setTime("")}>{t("todos.clear")}</Button> : null}
          </div>
        </div>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <DialogFooter>
        <Button className={control} type="button" variant="ghost" disabled={pending} onClick={onClose}>{t("todos.cancel")}</Button>
        <Button className={control} type="submit" disabled={!available || pending || !trimmedTitle || !changed || (editor.kind === "create" && !chosenBot)}>
          {pending ? t("todos.saving") : buttonLabel}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function WorkbenchTodos() {
  const t = useT()
  const client = useQueryClient()
  const origin = useCommunityMutationOrigin()
  const view = useCommunityViewSource("workbench-todos")
  const active = useConversationActivity()
  const [completed, setCompleted] = useState(false)
  const [editor, setEditor] = useState<TodoEditor | null>(null)
  const [deleting, setDeleting] = useState<CommunityTodo | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [rowError, setRowError] = useState<string | null>(null)
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set())
  const locks = useRef(new Set<string>())
  const canRequest = active && view.online
  const queryKey = ["workbench-todos", origin.registry?.accountId] as const
  const warningKey = [...queryKey, "reminder-warnings"]
  // Unconfirmed reminders outlive this view, so leaving the page does not hide them.
  const { data: warnings = noWarnings } = useQuery<string[]>({
    queryKey: warningKey, queryFn: () => noWarnings, enabled: false, staleTime: Infinity, gcTime: Infinity,
  })
  const listKey = (done: boolean) => [...queryKey, "list", done]
  const list = useInfiniteQuery({
    queryKey: listKey(completed),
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
  // Observed, not read during render: reminders that were due before this list loaded.
  const loadedAt = list.dataUpdatedAt
  const refreshAll = () => { void client.invalidateQueries({ queryKey }) }
  const data = view.online ? list.data : undefined
  const todos = data?.pages.flatMap((page) => page.todos) ?? []
  const editorPending = editor !== null && pending.has(editor.kind === "create" ? "create" : editor.todo.id)
  const deletePending = deleting !== null && pending.has(deleting.id)

  function removeFromList(done: boolean, id: string) {
    client.setQueryData<InfiniteData<TodoPage, string | null>>(listKey(done), (current) => current && {
      ...current,
      pages: current.pages.map((page) => ({ ...page, todos: page.todos.filter((todo) => todo.id !== id) })),
    })
  }

  async function save(command: TodoCommand) {
    const lock = command.kind === "create" ? "create" : command.id
    if (locks.current.has(lock)) return false
    const assert = view.tryCapture()
    if (!assert) return false
    const { token } = origin.begin()
    locks.current.add(lock)
    setPending(new Set(locks.current))
    setRowError(null)
    try {
      const path = command.kind === "create" ? todosPath : `${todosPath}/${encodeURIComponent(command.id)}`
      let result: { id: string; unconfirmed: boolean }
      try {
        const response = await origin.request<{ todo?: CommunityTodo }>(token, command.kind === "retry-reminder" ? `${path}/retry-reminder` : path, {
          method: command.kind === "update" ? "PATCH" : command.kind === "delete" ? "DELETE" : "POST",
          headers: command.kind === "create" ? { [COMMUNITY_BOT_ACTOR_HEADER]: command.botId, "Idempotency-Key": command.key } : undefined,
          body: "input" in command ? JSON.stringify(command.input) : undefined,
          signal: assert.signal,
          assertActive: assert,
        })
        result = { id: response.todo?.id ?? lock, unconfirmed: false }
      } catch (error) {
        const gone = command.kind === "delete" && error instanceof CommunityApiError && error.status === 404
        const unconfirmed = error instanceof CommunityApiError && error.status === 503
          && error.details?.[0] === "TODO_REMINDER_UNCONFIRMED" ? error.details[1] : undefined
        if (!gone && !unconfirmed) throw error
        result = { id: unconfirmed ?? lock, unconfirmed: Boolean(unconfirmed) }
      }
      assert()
      if (command.kind !== "update" || command.input.dueAt !== undefined || command.input.status) {
        client.setQueryData<string[]>(warningKey, (current = noWarnings) => {
          const others = current.filter((id) => id !== result.id)
          return result.unconfirmed ? [...others, result.id] : others
        })
      }
      if (command.kind === "create") setCompleted(false)
      if (command.kind === "delete") removeFromList(completed, command.id)
      if (command.kind === "update" && command.input.status) removeFromList(command.input.status === "open", command.id)
      refreshAll()
      return true
    } finally {
      locks.current.delete(lock)
      setPending(new Set(locks.current))
    }
  }

  async function undoComplete(todo: CommunityTodo) {
    const input = reopenRequest(todo)
    try {
      await origin.fetch(`${todosPath}/${encodeURIComponent(todo.id)}`, { method: "PATCH", body: JSON.stringify(input) })
    } catch (error) {
      if (!isAbortError(error)) toast.error(t("todos.undoError"))
    }
    refreshAll()
  }

  async function runRowCommand(command: TodoCommand) {
    try {
      return await save(command)
    } catch (error) {
      if (!isAbortError(error)) setRowError(t("todos.updateError"))
      return false
    }
  }

  async function complete(todo: CommunityTodo) {
    if (!await runRowCommand({ kind: "update", id: todo.id, input: { status: "done" } })) return
    toast.success(t("todos.done", { title: todo.title }), {
      action: { label: t("todos.undo"), onClick: () => { void undoComplete(todo) } },
    })
  }

  async function confirmDelete() {
    if (!deleting) return
    setDeleteError(null)
    try {
      if (await save({ kind: "delete", id: deleting.id })) setDeleting(null)
    } catch (error) {
      if (!isAbortError(error)) setDeleteError(t("todos.updateError"))
    }
  }

  return (
    <section className="grid min-w-0 gap-4" aria-label={t("todos.title")} data-testid="workbench-todos">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label={t("todos.statusAria")} className="flex gap-0.5 rounded-lg bg-muted p-0.5">
          <Button className={control} variant={completed ? "ghost" : "outline"} aria-pressed={!completed} onClick={() => setCompleted(false)}>{t("todos.open")}</Button>
          <Button className={control} variant={completed ? "outline" : "ghost"} aria-pressed={completed} onClick={() => setCompleted(true)}>{t("todos.completed")}</Button>
        </div>
        <Button className={control} disabled={!canRequest} onClick={() => setEditor({ kind: "create" })}>
          <Plus aria-hidden="true" /> {t("todos.new")}
        </Button>
      </div>
      {rowError ? <p role="alert" className="text-sm text-destructive">{rowError}</p> : null}
      {!view.online ? <p className="text-sm text-muted-foreground">{t("todos.offline")}</p> : null}
      {list.isError && !list.isFetchNextPageError ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          <p role="alert">{t("todos.loadError")}</p>
          <Button className={control} variant="outline" onClick={() => { void list.refetch() }} disabled={list.isFetching}>{t("todos.retry")}</Button>
        </div>
      ) : null}
      {view.online && list.isPending ? (
        <div role="status" aria-label={t("todos.loading")} className="divide-y divide-border rounded-lg border">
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
          <EmptyState compact icon={ClipboardCheck} label={t(completed ? "todos.emptyCompleted" : "todos.emptyOpen")} description={completed ? undefined : t("todos.emptyOpenDesc")} />
        </div>
      ) : null}
      {todos.length > 0 ? (
        <ul className="divide-y divide-border rounded-lg border">
          {todos.map((todo) => {
            const time = todo.doneAt ?? todo.dueAt
            const rowDisabled = !canRequest || pending.has(todo.id)
            const missed = !todo.doneAt && todo.dueAt !== null && !todo.remindedAt && Date.parse(todo.dueAt) + OVERDUE_GRACE_MS < loadedAt
            return (
              <li key={todo.id} className={rowLayout} aria-busy={pending.has(todo.id)}>
                <IconButton
                  className={rowAction}
                  variant="ghost"
                  tooltip={t(todo.doneAt ? "todos.reopen" : "todos.complete")}
                  aria-label={t(todo.doneAt ? "todos.reopenAria" : "todos.completeAria", { title: todo.title })}
                  disabled={rowDisabled}
                  onClick={() => {
                    if (todo.doneAt) setEditor({ kind: "reopen", todo })
                    else void complete(todo)
                  }}
                >
                  {todo.doneAt ? <RotateCcw aria-hidden="true" /> : <Square aria-hidden="true" />}
                </IconButton>
                <div className="min-w-0 flex-1">
                  <p className="wrap-break-word text-sm font-medium">{todo.title}</p>
                  {time ? (
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      {todo.doneAt ? <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" /> : <Bell className="size-3.5 shrink-0" aria-hidden="true" />}
                      <time dateTime={time}>{t(todo.doneAt ? "todos.completedAt" : todo.remindedAt ? "todos.remindedAt" : "todos.remindAt", { time: dateTime(time) })}</time>
                    </p>
                  ) : null}
                  {missed || warnings.includes(todo.id) ? (
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <p role="alert" className="text-xs text-destructive">{t("todos.reminderMissed")}</p>
                      <Button variant="outline" className={control} disabled={rowDisabled} onClick={() => { void runRowCommand({ kind: "retry-reminder", id: todo.id }) }}>
                        {t("todos.reminderRetry")}
                      </Button>
                    </div>
                  ) : null}
                </div>
                <IconButton variant="ghost" className={rowAction} tooltip={t("todos.edit")} aria-label={t("todos.editAria", { title: todo.title })} disabled={rowDisabled} onClick={() => setEditor({ kind: "edit", todo })}>
                  <Pencil aria-hidden="true" />
                </IconButton>
                <IconButton variant="ghost" className={rowAction} tooltip={t("todos.delete")} aria-label={t("todos.deleteAria", { title: todo.title })} disabled={rowDisabled} onClick={() => { setDeleteError(null); setDeleting(todo) }}>
                  <Trash2 aria-hidden="true" />
                </IconButton>
              </li>
            )
          })}
        </ul>
      ) : null}
      {data && list.hasNextPage ? (
        <Button className={`${control} justify-self-center`} variant="outline" disabled={list.isFetching || !canRequest} onClick={() => { void list.fetchNextPage() }}>
          {t(list.isFetchingNextPage ? "todos.loadingMore" : list.isFetchNextPageError ? "todos.loadMoreRetry" : "todos.loadMore")}
        </Button>
      ) : null}
      <Dialog open={view.online && editor !== null} onOpenChange={(open) => { if (!open && !editorPending) setEditor(null) }}>
        <DialogContent showCloseButton={false} data-testid="workbench-todo-editor">
          {editor ? <TaskEditor editor={editor} pending={editorPending} available={canRequest} onClose={() => setEditor(null)} onSave={save} /> : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        alert
        open={view.online && deleting !== null}
        onOpenChange={(open) => { if (!open && !deletePending) setDeleting(null) }}
        title={t("todos.deleteTitle", { title: deleting?.title ?? "" })}
        description={t("todos.deleteDesc")}
        cancelLabel={t("todos.cancel")}
        confirmLabel={t("todos.delete")}
        loadingLabel={t("todos.deleting")}
        loading={deletePending}
        error={deleteError}
        onConfirm={() => { void confirmDelete() }}
      />
    </section>
  )
}
