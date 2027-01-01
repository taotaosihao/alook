"use client"

import { useDeferredValue, useId, useRef, useState } from "react"
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { SHARED_NOTE_TAG, MAX_NOTE_CONTENT, type NoteDetail, type NotePage, type NoteSummary, type NoteTag, type NoteUpdateRequest, type NoteView } from "@alook/shared"
import { Archive, ArchiveRestore, Bookmark, ExternalLink, Pencil, Plus, RefreshCw, Search, Trash2 } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { useCommunityRouter } from "@/contexts/community/module-route"
import { useConversationActivity } from "@/contexts/view-activity"
import { useCommunityMutationOrigin } from "@/hooks/community/community-origin"
import { useMeetingSetup } from "@/hooks/community/use-meetings"
import { useBots } from "@/hooks/community/use-bots"
import { useDefaultBot } from "@/hooks/community/use-default-bot"
import { useCommunityViewSource } from "@/hooks/community/use-community-view-source"
import { isAbortError } from "@/lib/errors"
import { currentDateLocale, useT } from "@/lib/i18n"
import { dmHref } from "@/lib/community/navigation/community-route"
import { cn } from "@/lib/utils"
import { EmptyState } from "../empty-state"
import { MeetingList } from "../meetings/meeting-list"
import { MessageBody } from "../messages/markdown/message-body"
import { handleMessageExternalLinkClick } from "../messages/markdown/message-external-link"

const notesPath = "/api/community/notes"
const control = "h-11 sm:h-9"
const ORGANIZING_REFRESH_MS = 5000
const views = [["all", "notes.all"], ["note", "notes.notes"], ["bookmark", "notes.bookmarks"], ["archived", "notes.archived"]] as const

const shortDate = (iso: string) => new Date(iso).toLocaleDateString(currentDateLocale(), { month: "short", day: "numeric" })
const plain = (text: string) => text.replace(/^[#>\-*\s]+/gm, "").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim()

function useNoteBots(enabled: boolean, preferred: string | null) {
  const bots = useBots({ enabled })
  const [picked, setPicked] = useState<string | null>(null)
  const options = bots.bots.filter((bot) => bot.isActive && bot.machineId)
    .map((bot) => ({ value: bot.id, label: bot.discriminator ? `${bot.name}#${bot.discriminator}` : bot.name }))
  const botId = (options.find((option) => option.value === picked) ?? options.find((option) => option.value === preferred) ?? (options.length === 1 ? options[0] : undefined))?.value ?? null
  return { options, botId, setPicked, isPending: bots.isPending }
}

function BotField({ bots, disabled }: { bots: ReturnType<typeof useNoteBots>; disabled: boolean }) {
  const t = useT()
  const labelId = useId()
  return (
    <div className="grid gap-2">
      <Label id={labelId}>{t("notes.bot")}</Label>
      <Select items={bots.options} value={bots.botId} onValueChange={bots.setPicked} disabled={disabled || bots.options.length === 0}>
        <SelectTrigger className="w-full data-[size=default]:h-11 sm:data-[size=default]:h-9" aria-labelledby={labelId}>
          <SelectValue placeholder={t(bots.isPending ? "todos.botLoading" : "todos.botPlaceholder")} />
        </SelectTrigger>
        <SelectContent>
          {bots.options.map((bot) => <SelectItem className="min-h-11 sm:min-h-9" key={bot.value} value={bot.value}>{bot.label}</SelectItem>)}
        </SelectContent>
      </Select>
      {!bots.isPending && bots.options.length === 0 ? <p className="text-sm text-muted-foreground">{t("notes.botNone")}</p> : null}
    </div>
  )
}

type Send = <T>(path: string, init: { method: string; body?: unknown; key?: string }) => Promise<T | null>

const requests = {
  capture: { title: "notes.new", description: "notes.newDesc", start: "notes.send", sent: "notes.captured" },
  tidy: { title: "notes.tidy", description: "notes.tidyDesc", start: "notes.tidyStart", sent: "notes.tidySent" },
  "shared-memory": { title: "notes.sharedMemory", description: "notes.sharedMemoryDesc", start: "notes.sharedMemoryStart", sent: "notes.sharedMemorySent" },
} as const

function BotRequest({ kind, fixedBot, preferredBot, send, onClose }: { kind: keyof typeof requests; fixedBot: string | null; preferredBot: string | null; send: Send; onClose: () => void }) {
  const t = useT()
  const textId = useId()
  const [text, setText] = useState("")
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const attempt = useRef<{ input: string; key: string } | null>(null)
  const bots = useNoteBots(true, fixedBot ?? preferredBot)
  const words = requests[kind]
  const ready = Boolean(bots.botId) && (kind !== "capture" || Boolean(text.trim()))
  return (
    <form className="grid min-w-0 gap-4" onSubmit={async (event) => {
      event.preventDefault()
      if (!ready || pending) return
      setPending(true)
      setFailed(false)
      const address = /^https?:\/\/\S+$/.test(text.trim()) ? text.trim() : null
      const body = kind !== "capture" ? { botId: bots.botId } : { botId: bots.botId, text: address ? "" : text.trim(), ...(address ? { source: { url: address } } : {}) }
      const input = JSON.stringify(body)
      if (attempt.current?.input !== input) attempt.current = { input, key: crypto.randomUUID() }
      try {
        if (await send(`${notesPath}/${kind}`, { method: "POST", body, key: attempt.current.key })) {
          toast.success(t(words.sent))
          onClose()
        }
      } catch (error) {
        if (!isAbortError(error)) setFailed(true)
      } finally {
        setPending(false)
      }
    }}>
      <DialogHeader>
        <DialogTitle>{t(words.title)}</DialogTitle>
        <DialogDescription>{t(words.description)}</DialogDescription>
      </DialogHeader>
      {kind === "capture" ? (
        <div className="grid gap-2">
          <Label htmlFor={textId}>{t("notes.input")}</Label>
          <Textarea id={textId} className="max-h-60 min-h-28" value={text} maxLength={MAX_NOTE_CONTENT} disabled={pending} placeholder={t("notes.inputHint")} onChange={(event) => setText(event.target.value)} />
        </div>
      ) : null}
      <BotField bots={bots} disabled={pending} />
      {failed ? <p role="alert" className="text-sm text-destructive">{t("notes.sendError")}</p> : null}
      <DialogFooter>
        <Button className={control} type="button" variant="ghost" disabled={pending} onClick={onClose}>{t("todos.cancel")}</Button>
        <Button className={control} type="submit" disabled={!ready || pending}>{t(pending ? "notes.sending" : words.start)}</Button>
      </DialogFooter>
    </form>
  )
}

function NoteEditor({ note, onSave, onCancel }: { note: NoteDetail; onSave: (patch: NoteUpdateRequest) => Promise<boolean>; onCancel: () => void }) {
  const t = useT()
  const id = useId()
  const [title, setTitle] = useState(note.title)
  const [content, setContent] = useState(note.content)
  const [tags, setTags] = useState(note.tags.join(" "))
  const [kind, setKind] = useState(note.kind)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  return (
    <form className="grid min-w-0 gap-4" onSubmit={async (event) => {
      event.preventDefault()
      if (!title.trim() || pending) return
      setPending(true)
      setFailed(false)
      try {
        await onSave({ title: title.trim(), content, kind, tags: [...new Set(tags.split(/[\s,，、#]+/).filter(Boolean))].slice(0, 10) })
      } catch (error) {
        if (!isAbortError(error)) setFailed(true)
      } finally {
        setPending(false)
      }
    }}>
      <DialogHeader><DialogTitle>{t("notes.edit")}</DialogTitle></DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-title`}>{t("notes.titleLabel")}</Label>
        <Input id={`${id}-title`} className={control} value={title} maxLength={200} required disabled={pending} onChange={(event) => setTitle(event.target.value)} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-content`}>{t("notes.contentLabel")}</Label>
        <Textarea id={`${id}-content`} className="max-h-80 min-h-40" value={content} maxLength={MAX_NOTE_CONTENT} disabled={pending} onChange={(event) => setContent(event.target.value)} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-tags`}>{t("notes.tagsLabel")}</Label>
        <Input id={`${id}-tags`} className={control} value={tags} placeholder={t("notes.tagsHint")} disabled={pending} onChange={(event) => setTags(event.target.value)} />
      </div>
      <div role="group" aria-label={t("notes.kindLabel")} className="flex gap-1">
        {(["note", "bookmark"] as const).map((value) => (
          <Button key={value} type="button" className={control} variant={kind === value ? "secondary" : "ghost"} aria-pressed={kind === value} disabled={pending} onClick={() => setKind(value)}>
            {t(value === "note" ? "notes.notes" : "notes.bookmarks")}
          </Button>
        ))}
      </div>
      {failed ? <p role="alert" className="text-sm text-destructive">{t("notes.updateError")}</p> : null}
      <DialogFooter>
        <Button className={control} type="button" variant="ghost" disabled={pending} onClick={onCancel}>{t("todos.cancel")}</Button>
        <Button className={control} type="submit" disabled={!title.trim() || pending}>{t(pending ? "todos.saving" : "todos.saveChanges")}</Button>
      </DialogFooter>
    </form>
  )
}

export function NotesView() {
  const t = useT()
  const client = useQueryClient()
  const router = useCommunityRouter()
  const origin = useCommunityMutationOrigin()
  const view = useCommunityViewSource("notes")
  const active = useConversationActivity()
  const [section, setSection] = useState<NoteView>("all")
  const [showMeetings, setShowMeetings] = useState(false)
  const meetings = useMeetingSetup(active)
  const [tag, setTag] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const query = useDeferredValue(search.trim())
  const [request, setRequest] = useState<keyof typeof requests | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [showOriginal, setShowOriginal] = useState(false)
  const [deleting, setDeleting] = useState<NoteSummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const canRequest = active && view.online
  const queryKey = ["notes", origin.registry?.accountId] as const

  const list = useInfiniteQuery({
    queryKey: [...queryKey, "list", section, tag, query],
    enabled: canRequest,
    retry: false,
    initialPageParam: null as string | null,
    getNextPageParam: (page: NotePage) => page.nextCursor ?? undefined,
    placeholderData: (previous) => previous,
    refetchInterval: ({ state }) => (state.data?.pages.some((page) => page.notes.some((note) => note.state === "organizing" && note.message)) ? ORGANIZING_REFRESH_MS : false),
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ view: section, ...(tag ? { tag } : {}), ...(query ? { q: query } : {}), ...(pageParam ? { cursor: pageParam } : {}) })
      return origin.fetch<NotePage>(`${notesPath}?${params}`, { signal })
    },
  })
  const tags = useQuery({
    queryKey: [...queryKey, "tags"], enabled: canRequest, retry: false,
    queryFn: ({ signal }) => origin.fetch<{ tags: NoteTag[] }>(`${notesPath}/tags`, { signal }),
  })
  const detail = useQuery<{ note: NoteDetail }>({
    queryKey: [...queryKey, "detail", openId], enabled: canRequest && openId !== null, retry: false,
    refetchInterval: ({ state }) => (state.data?.note.state === "organizing" && !editing ? ORGANIZING_REFRESH_MS : false),
    queryFn: ({ signal }) => origin.fetch<{ note: NoteDetail }>(`${notesPath}/${encodeURIComponent(openId!)}`, { signal }),
  })
  const notes = view.online ? list.data?.pages.flatMap((page) => page.notes) ?? [] : []
  const note = detail.data?.note
  const shared = Boolean(note?.tags.includes(SHARED_NOTE_TAG))
  const lastBot = notes.find((item) => item.botId)?.botId ?? null
  const { botId: defaultBot } = useDefaultBot(canRequest)

  const send: Send = async <T,>(path: string, init: { method: string; body?: unknown; key?: string }) => {
    const assert = view.tryCapture()
    if (!assert) throw new Error("offline")
    const { token } = origin.begin()
    const result = await origin.request<T>(token, path, {
      method: init.method,
      headers: init.key ? { "Idempotency-Key": init.key } : undefined,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: assert.signal,
      assertActive: assert,
    })
    assert()
    await client.invalidateQueries({ queryKey })
    return result
  }

  async function act(path: string, init: { method: string; body?: unknown }): Promise<boolean> {
    if (busy) return false
    setBusy(true)
    setError(null)
    try {
      await send(path, init)
      return true
    } catch (cause) {
      if (!isAbortError(cause)) setError(t("notes.updateError"))
      return false
    } finally {
      setBusy(false)
    }
  }

  function open(id: string | null) {
    setOpenId(id)
    setEditing(false)
    setShowOriginal(false)
    setError(null)
  }

  async function archive(item: NoteSummary, archived: boolean) {
    if (!await act(`${notesPath}/${encodeURIComponent(item.id)}`, { method: "PATCH", body: { archived } })) return
    open(null)
    toast.success(t(archived ? "notes.archivedDone" : "notes.restoredDone"))
  }

  const path = (id: string) => `${notesPath}/${encodeURIComponent(id)}`
  const filtered = Boolean(query || tag)

  return (
    <section className="grid min-w-0 gap-4" aria-label={t("notes.title")} data-testid="notes-view">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label={t("notes.viewAria")} className="flex gap-0.5 rounded-lg bg-muted p-0.5">
          {views.map(([value, label]) => (
            <Button key={value} className={cn(control, "px-2.5 sm:px-3")} variant={!showMeetings && section === value ? "outline" : "ghost"} aria-pressed={!showMeetings && section === value} onClick={() => { setSection(value); setShowMeetings(false) }}>{t(label)}</Button>
          ))}
          {meetings.data?.transcribers.length ? <Button className={cn(control, "px-2.5 sm:px-3")} variant={showMeetings ? "outline" : "ghost"} aria-pressed={showMeetings} onClick={() => setShowMeetings(true)}>{t("meetings.list")}</Button> : null}
        </div>
        <div className={cn("flex flex-wrap gap-2", showMeetings && "hidden")}>
          {tags.data && !tags.data.tags.some((item) => item.tag === SHARED_NOTE_TAG)
            ? <Button className={control} variant="outline" disabled={!canRequest} onClick={() => setRequest("shared-memory")}>{t("notes.sharedMemory")}</Button> : null}
          <Button className={control} variant="outline" disabled={!canRequest || notes.length === 0} onClick={() => setRequest("tidy")}>{t("notes.tidy")}</Button>
          <Button className={control} disabled={!canRequest} onClick={() => setRequest("capture")}><Plus aria-hidden="true" /> {t("notes.new")}</Button>
        </div>
      </div>
      {showMeetings ? <MeetingList /> : <>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input className={cn(control, "pl-9")} type="search" value={search} maxLength={200} aria-label={t("notes.search")} placeholder={t("notes.search")} onChange={(event) => setSearch(event.target.value)} />
      </div>
      {tags.data && tags.data.tags.length > 0 && section !== "archived" ? (
        <div role="group" aria-label={t("notes.tagsLabel")} className="flex max-h-20 flex-wrap gap-1 overflow-hidden">
          {tags.data.tags.slice(0, 24).map((item) => (
            <Button key={item.tag} size="sm" className="h-9 max-w-40 rounded-full sm:h-7" variant={tag === item.tag ? "secondary" : "ghost"} aria-pressed={tag === item.tag} onClick={() => setTag(tag === item.tag ? null : item.tag)}>
              <span className="truncate">#{item.tag}</span><span className="text-xs text-muted-foreground tabular-nums">{item.count}</span>
            </Button>
          ))}
        </div>
      ) : null}
      {!view.online ? <p className="text-sm text-muted-foreground">{t("notes.offline")}</p> : null}
      {list.isError ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          <p role="alert">{t("notes.loadError")}</p>
          <Button className={control} variant="outline" disabled={list.isFetching} onClick={() => { void list.refetch() }}>{t("todos.retry")}</Button>
        </div>
      ) : null}
      {view.online && list.isPending ? (
        <div role="status" aria-label={t("notes.loading")} className="divide-y divide-border rounded-lg border">
          {[0, 1, 2].map((row) => <div key={row} className="grid gap-2 px-4 py-3"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-3 w-4/5" /><Skeleton className="h-3 w-24" /></div>)}
        </div>
      ) : null}
      {view.online && list.data && notes.length === 0 ? (
        <div className="flex min-h-42">
          <EmptyState compact icon={Bookmark} label={t(filtered ? "notes.emptySearch" : section === "archived" ? "notes.emptyArchived" : "notes.empty")} description={filtered || section === "archived" ? undefined : t("notes.emptyDesc")} />
        </div>
      ) : null}
      {notes.length > 0 ? (
        <ul className="divide-y divide-border rounded-lg border">
          {notes.map((item) => (
            <li key={item.id}>
              <button type="button" className="grid w-full min-w-0 gap-1 px-4 py-3 text-left transition-colors duration-150 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset" onClick={() => open(item.id)}>
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{item.title || item.sourceTitle || plain(item.excerpt).slice(0, 60) || t("notes.untitled")}</span>
                  {item.state === "organizing" ? <span className="shrink-0 text-xs text-muted-foreground">{t(item.message ? "notes.organizing" : "notes.undelivered")}</span> : null}
                  <time className="shrink-0 text-xs text-muted-foreground" dateTime={item.createdAt}>{shortDate(item.createdAt)}</time>
                </span>
                <span className="line-clamp-2 text-sm wrap-anywhere text-muted-foreground">{plain(item.excerpt)}</span>
                {item.tags.length > 0 || item.sourceUrl ? (
                  <span className="flex min-w-0 flex-wrap gap-x-2 text-xs text-muted-foreground">
                    {item.sourceUrl ? <span className="truncate">{new URL(item.sourceUrl).hostname}</span> : null}
                    {item.tags.map((value) => <span key={value}>#{value}</span>)}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {list.hasNextPage ? (
        <Button className={`${control} justify-self-center`} variant="outline" disabled={list.isFetching || !canRequest} onClick={() => { void list.fetchNextPage() }}>{t(list.isFetchingNextPage ? "todos.loadingMore" : "todos.loadMore")}</Button>
      ) : null}
      </>}

      <Dialog open={view.online && request !== null} onOpenChange={(next) => { if (!next) setRequest(null) }}>
        <DialogContent showCloseButton={false}>
          {request ? <BotRequest kind={request} fixedBot={request === "shared-memory" ? defaultBot : null} preferredBot={lastBot} send={send} onClose={() => setRequest(null)} /> : null}
        </DialogContent>
      </Dialog>
      <Dialog open={view.online && openId !== null && deleting === null} onOpenChange={(next) => { if (!next && !busy) open(null) }}>
        <DialogContent className="sm:max-w-2xl" data-testid="note-detail">
          {!note ? (
            <DialogHeader>
              <DialogTitle>{t("notes.title")}</DialogTitle>
              {detail.isError ? <p role="alert" className="text-sm text-destructive">{t("notes.loadError")}</p> : <Skeleton className="h-24 w-full" />}
            </DialogHeader>
          ) : editing ? (
            <NoteEditor note={note} onCancel={() => setEditing(false)} onSave={async (patch) => {
              await send(path(note.id), { method: "PATCH", body: patch })
              setEditing(false)
              return true
            }} />
          ) : (
            <div className="grid min-w-0 gap-4">
              <DialogHeader>
                <DialogTitle className="pr-8 wrap-anywhere">{note.title || note.sourceTitle || t("notes.untitled")}</DialogTitle>
                <DialogDescription>
                  {[shortDate(note.createdAt), note.title ? note.sourceTitle : null, ...note.tags.map((value) => `#${value}`)].filter(Boolean).join(" · ")}
                </DialogDescription>
              </DialogHeader>
              <ScrollArea className="max-h-[50vh]" viewportClassName="max-h-[50vh] scroll-fade-y scroll-fade-4">
                <div className="grid gap-3">
                  {note.state === "organizing" ? <p role="status" className="text-sm text-muted-foreground">{t(note.message ? "notes.organizingDesc" : "notes.undeliveredDesc")}</p> : null}
                  {note.content ? <MessageBody text={note.content} /> : null}
                  {note.original && (showOriginal || !note.content) ? (
                    <div className="rounded-lg bg-muted px-3 py-2">
                      <p className="mb-1 text-xs text-muted-foreground">{t("notes.original")}</p>
                      <p className="text-sm wrap-anywhere whitespace-pre-wrap select-text">{note.original}</p>
                    </div>
                  ) : null}
                </div>
              </ScrollArea>
              <div className="flex flex-wrap gap-1">
                {note.sourceUrl ? (
                  <Button className={control} variant="ghost" nativeButton={false} render={<a href={note.sourceUrl} target="_blank" rel="noopener noreferrer" onClick={(event) => { void handleMessageExternalLinkClick(event, event.currentTarget.href) }} />}><ExternalLink aria-hidden="true" /> {t("notes.openSource")}</Button>
                ) : null}
                {note.original && note.content ? <Button className={control} variant="ghost" aria-expanded={showOriginal} onClick={() => setShowOriginal(!showOriginal)}>{t(showOriginal ? "notes.hideOriginal" : "notes.showOriginal")}</Button> : null}
                {note.message ? <Button className={control} variant="ghost" onClick={() => router.push(`${dmHref(note.message!.channelId)}?seq=${note.message!.seq}`)}>{t("notes.openMessage")}</Button> : null}
                {note.content && !note.archived ? (
                  <Button className={control} variant={shared ? "secondary" : "ghost"} aria-pressed={shared} disabled={busy} onClick={() => {
                    void act(path(note.id), { method: "PATCH", body: { tags: shared ? note.tags.filter((value) => value !== SHARED_NOTE_TAG) : [...note.tags, SHARED_NOTE_TAG] } })
                  }}>{t("notes.useShared")}</Button>
                ) : null}
              </div>
              {shared && !note.archived ? <p className="text-xs text-muted-foreground">{t("notes.useSharedDesc")}</p> : null}
              {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
              <DialogFooter>
                <Button className={cn(control, "sm:mr-auto")} variant="ghost" disabled={busy} onClick={() => setDeleting(note)}><Trash2 aria-hidden="true" /> {t("notes.delete")}</Button>
                <Button className={control} variant="ghost" disabled={busy} onClick={() => { void archive(note, !note.archived) }}>
                  {note.archived ? <ArchiveRestore aria-hidden="true" /> : <Archive aria-hidden="true" />} {t(note.archived ? "notes.restore" : "notes.archive")}
                </Button>
                <Button className={control} variant="outline" disabled={busy || (!note.botId && !lastBot)} onClick={() => { void act(`${path(note.id)}/organize`, { method: "POST", body: note.botId ? {} : { botId: lastBot } }) }}>
                  <RefreshCw aria-hidden="true" /> {t("notes.organize")}
                </Button>
                <Button className={control} disabled={busy} onClick={() => setEditing(true)}><Pencil aria-hidden="true" /> {t("notes.edit")}</Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        alert
        open={view.online && deleting !== null}
        onOpenChange={(next) => { if (!next && !busy) setDeleting(null) }}
        title={t("notes.deleteTitle")}
        description={t("notes.deleteDesc")}
        cancelLabel={t("todos.cancel")}
        confirmLabel={t("notes.delete")}
        loadingLabel={t("todos.deleting")}
        loading={busy}
        error={error}
        onConfirm={() => {
          if (!deleting) return
          void act(path(deleting.id), { method: "DELETE" }).then((done) => { if (done) { setDeleting(null); open(null) } })
        }}
      />
    </section>
  )
}
