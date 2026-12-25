"use client"

import { useId, useRef, useState, type ChangeEvent, type DragEvent, type SubmitEvent } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Archive, ArrowUp, Download, FileIcon, Folder, Inbox, LoaderCircle, RefreshCw, Trash2, X } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { FieldError } from "@/components/ui/field"
import { IconButton } from "@/components/ui/icon-button"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { useConversationActivity } from "@/contexts/view-activity"
import { useCommunityMutationOrigin, useCommunityOnlineAccount } from "@/hooks/community/community-origin"
import { useCommunityViewSource } from "@/hooks/community/use-community-view-source"
import { useHydratedClient } from "@/hooks/use-hydrated-client"
import { formatAttachmentSize } from "@/lib/community/media/attachment-presentation"
import { ApiError, isAbortError } from "@/lib/errors"
import { saveFile, type FileSaveResult } from "@/lib/file-save"
import { useT } from "@/lib/i18n"
import type { MessageKey } from "@/lib/i18n/messages/en"
import { cn } from "@/lib/utils"
import { useCommunityPreviewNavigation } from "../shell/community-preview-navigation"
import { DEVICE_FILE_LIMIT, DeviceFileError } from "./device-files-error"
import { DeviceFilesSent } from "./device-files-sent"
import {
  DEVICE_FILES_API,
  DEVICE_FILE_TIMEOUT_MS,
  WEB_DEVICE_FILE_TARGET,
  deviceFileInboxSchema,
  deviceFileTargetsSchema,
  downloadDeviceFile,
  prepareDeviceFile,
  selectDeviceFileSource,
  uploadDeviceFile,
  type DeviceFileEntry,
  type DeviceFileSource,
} from "./device-files-transfer"

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })
const actionSize = "max-sm:min-h-11 max-sm:min-w-11"
const INBOX_REFRESH_MS = 15_000
const MAX_SELECTED = 20

type Feedback = { text: string; error?: boolean }
type QueueItem = { key: number; source: DeviceFileSource; step: "queued" | "preparing" | "sending"; error: DeviceFileError | null }

const saveMessages = { saved: "files.saved", cancelled: null } as const
function saveFeedback(result: FileSaveResult): { key: MessageKey; error: boolean } | null {
  if (result.status === "error") return { key: result.code === "busy" ? "files.saveBusy" : "files.saveError", error: true }
  if (result.status === "started") return { key: result.destination === "share" ? "files.shareOpened" : "files.downloadStarted", error: false }
  const key = saveMessages[result.status]
  return key && { key, error: false }
}

function TransferFeedback({ feedback }: { feedback: Feedback | null }) {
  if (!feedback) return null
  if (feedback.error) return <FieldError>{feedback.text}</FieldError>
  return <p role="status" className="text-sm text-muted-foreground">{feedback.text}</p>
}

function DeviceFileTransfers({ scopeId }: { scopeId: string }) {
  const t = useT()
  const queryClient = useQueryClient()
  const origin = useCommunityMutationOrigin()
  const view = useCommunityViewSource("device-files")
  const canPickFolder = useHydratedClient() && "webkitdirectory" in HTMLInputElement.prototype
  const sendTitleId = useId()
  const targetLabelId = useId()
  const inboxTitleId = useId()
  const fileInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const nextKey = useRef(0)
  const dragDepth = useRef(0)
  const sendLock = useRef(false)
  const downloadLock = useRef(false)
  const [targetId, setTargetId] = useState<string | null>(null)
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [dragging, setDragging] = useState(false)
  const [sendStatus, setSendStatus] = useState<Feedback | null>(null)
  const [progress, setProgress] = useState<{ current: number; total: number; percent: number } | null>(null)
  const stopSending = useRef<AbortController | null>(null)
  const [downloading, setDownloading] = useState<{ id: string; percent: number } | null>(null)
  const [downloadStatus, setDownloadStatus] = useState<Feedback | null>(null)
  const [deleting, setDeleting] = useState<DeviceFileEntry | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const targets = useQuery({
    queryKey: ["device-files", scopeId, "targets"],
    queryFn: async ({ signal }) => deviceFileTargetsSchema.parse(await origin.fetch<unknown>(`${DEVICE_FILES_API}/targets`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(DEVICE_FILE_TIMEOUT_MS)]),
    })).targets,
    gcTime: 0,
    retry: false,
  })
  const inbox = useQuery({
    queryKey: ["device-files", scopeId, "inbox"],
    queryFn: async ({ signal }) => deviceFileInboxSchema.parse(await origin.fetch<unknown>(`${DEVICE_FILES_API}/inbox`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(DEVICE_FILE_TIMEOUT_MS)]),
    })).files,
    gcTime: 0,
    retry: false,
    refetchInterval: INBOX_REFRESH_MS,
    refetchOnWindowFocus: true,
  })
  const deviceName = (id: string | null | undefined) => id === WEB_DEVICE_FILE_TARGET ? t("files.webInbox")
    : targets.data?.find((device) => device.id === id)?.name ?? t("files.unknownDevice")
  const names = new Map<string, number>()
  for (const { name } of targets.data ?? []) names.set(name, (names.get(name) ?? 0) + 1)
  const choices = (targets.data ?? []).map(({ id, name }) => ({
    value: id,
    label: id === WEB_DEVICE_FILE_TARGET ? t("files.webInbox") : names.get(name) === 1 ? name : `${name} · ${id.slice(-6)}`,
  }))
  const destination = choices.find(({ value }) => value === targetId)
  const sending = progress !== null
  const describe = (error: DeviceFileError) => t(error.key, error.params)

  function addFiles(files: File[], folder: boolean) {
    if (files.length === 0 || sendLock.current) return
    const added: QueueItem[] = []
    let problem: DeviceFileError | null = null
    for (const selection of folder ? [files] : files.map((file) => [file])) {
      if (queue.length + added.length >= MAX_SELECTED) {
        problem = new DeviceFileError("files.error.tooMany", { count: MAX_SELECTED })
        break
      }
      try {
        added.push({ key: nextKey.current++, source: selectDeviceFileSource(selection, folder), step: "queued", error: null })
      } catch (error) {
        problem = error instanceof DeviceFileError ? error : new DeviceFileError("files.error.read")
      }
    }
    setQueue([...queue, ...added])
    setSendStatus(problem && { error: true, text: describe(problem) })
  }

  function pickSource(event: ChangeEvent<HTMLInputElement>, folder: boolean) {
    const files = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = ""
    addFiles(files, folder)
  }

  const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files")
  function drop(event: DragEvent) {
    if (!carriesFiles(event)) return
    event.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    const hasFolder = Array.from(event.dataTransfer.items ?? []).some((item) => item.webkitGetAsEntry?.()?.isDirectory)
    if (hasFolder) setSendStatus({ error: true, text: t("files.error.dropFolder") })
    else addFiles(Array.from(event.dataTransfer.files), false)
  }

  async function send(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (queue.length === 0 || !destination || sendLock.current) return
    const lease = view.tryCapture()
    if (!lease) return
    const { value: target, label: device } = destination
    const items = queue
    const stop = stopSending.current = new AbortController()
    const patch = (key: number, change: Partial<QueueItem>) => setQueue((current) => current.map((item) => item.key === key ? { ...item, ...change } : item))
    sendLock.current = true
    setSendStatus(null)
    let sent = 0
    try {
      for (const [index, { key, source }] of items.entries()) {
        setProgress({ current: index + 1, total: items.length, percent: 0 })
        patch(key, { step: "preparing", error: null })
        let posted = false
        try {
          const { bytes, hash } = await prepareDeviceFile(source, () => { lease.assertOwner(); stop.signal.throwIfAborted() })
          patch(key, { step: "sending" })
          posted = true
          const file = await origin.runForAccount((options) => uploadDeviceFile({ target, name: source.name, hash, bytes }, {
            ...options,
            signal: AbortSignal.any([lease.signal, stop.signal, ...options.signal ? [options.signal] : []]),
            onProgress: (bytesSent) => {
              const percent = source.size === 0 ? 100 : Math.min(100, Math.floor(bytesSent / source.size * 100))
              setProgress((current) => current && current.percent !== percent ? { ...current, percent } : current)
            },
          }))
          if (file.name !== source.name || file.size !== source.size || file.sha256 !== hash || file.targetMachineId !== target) {
            throw new Error("Mismatched transfer receipt")
          }
          sent += 1
          setQueue((current) => current.filter((item) => item.key !== key))
        } catch (error) {
          if (stop.signal.aborted && !lease.signal.aborted) {
            patch(key, { step: "queued" })
            setSendStatus({ text: t("files.stopped") })
            return
          }
          if (lease.signal.aborted || isAbortError(error)) return
          const targetGone = error instanceof ApiError && error.status === 404
          patch(key, { step: "queued", error: error instanceof DeviceFileError ? error : new DeviceFileError(
            targetGone ? "files.error.target"
              : error instanceof ApiError && error.status === 413 ? "files.error.size"
              : posted ? "files.error.unconfirmed" : "files.error.read",
          ) })
          if (targetGone) {
            setTargetId(null)
            void targets.refetch()
            break
          }
        }
      }
      if (sent === items.length) {
        setSendStatus({ text: sent === 1
          ? t("files.sentOne", { name: items[0]!.source.name, device })
          : t("files.sentMany", { count: sent, device }) })
      } else if (sent > 0) {
        setSendStatus({ error: true, text: t("files.sentSome", { count: sent }) })
      }
      if (sent > 0) void queryClient.invalidateQueries({ queryKey: ["device-files", scopeId, "sent"] })
      if (sent > 0 && target === WEB_DEVICE_FILE_TARGET) void inbox.refetch()
    } finally {
      sendLock.current = false
      stopSending.current = null
      if (!lease.signal.aborted) setProgress(null)
    }
  }

  async function download(file: DeviceFileEntry) {
    if (downloadLock.current) return
    const lease = view.tryCapture()
    if (!lease) return
    downloadLock.current = true
    setDownloading({ id: file.id, percent: 0 })
    setDownloadStatus(null)
    try {
      const result = await origin.runForAccount(async (options) => {
        const signal = options.signal ? AbortSignal.any([options.signal, lease.signal]) : lease.signal
        const blob = await downloadDeviceFile(file, {
          ...options,
          signal,
          onProgress: (received) => {
            const percent = file.size === 0 ? 100 : Math.floor(received / file.size * 100)
            setDownloading((current) => current?.id === file.id && current.percent !== percent ? { id: file.id, percent } : current)
          },
        })
        lease.assertOwner()
        return saveFile(blob, file.name, { signal })
      })
      const outcome = saveFeedback(result)
      if (outcome) setDownloadStatus({ text: t(outcome.key), error: outcome.error })
    } catch (error) {
      if (lease.signal.aborted || isAbortError(error)) return
      setDownloadStatus({ error: true, text: error instanceof DeviceFileError ? describe(error) : t("files.downloadError") })
    } finally {
      downloadLock.current = false
      if (!lease.signal.aborted) setDownloading(null)
    }
  }

  async function confirmDelete() {
    if (!deleting || deletePending) return
    const lease = view.tryCapture()
    if (!lease) return
    setDeletePending(true)
    setDeleteError(null)
    try {
      try {
        await origin.fetch(`${DEVICE_FILES_API}/${encodeURIComponent(deleting.id)}`, {
          method: "DELETE", signal: lease.signal, assertActive: lease.assertOwner,
        })
      } catch (error) {
        // Already expired or deleted elsewhere.
        if (!(error instanceof ApiError && error.status === 404)) throw error
      }
      setDeleting(null)
      setDownloadStatus(null)
      void inbox.refetch()
    } catch (error) {
      if (lease.signal.aborted || isAbortError(error)) return
      setDeleteError(t("files.deleteError"))
    } finally {
      if (!lease.signal.aborted) setDeletePending(false)
    }
  }

  return (
    <>
      <section aria-labelledby={sendTitleId} className="flex min-w-0 flex-col gap-4">
        <h2 id={sendTitleId} className="text-base font-semibold">{t("files.sendTitle")}</h2>
        <form
          onSubmit={(event) => { void send(event) }}
          data-testid="device-files-drop"
          data-dragging={dragging || undefined}
          className={cn("rounded-xl border bg-card", dragging && "border-ring ring-2 ring-ring")}
          onDragEnter={(event) => { if (carriesFiles(event)) { event.preventDefault(); dragDepth.current += 1; setDragging(!sending) } }}
          onDragOver={(event) => { if (carriesFiles(event)) event.preventDefault() }}
          onDragLeave={(event) => { if (carriesFiles(event)) { dragDepth.current = Math.max(0, dragDepth.current - 1); if (dragDepth.current === 0) setDragging(false) } }}
          onDrop={drop}
        >
          <div className="flex min-w-0 flex-col gap-4 p-4">
            <div className="flex min-w-0 flex-col gap-2">
              <Label id={targetLabelId}>{t("files.destination")}</Label>
              {targets.isPending ? (
                <Skeleton className="h-11 w-full sm:h-9 sm:max-w-80" aria-label={t("files.destinationLoading")} />
              ) : (
                <Select items={choices} value={destination?.value ?? null} onValueChange={setTargetId} disabled={sending || choices.length === 0}>
                  <SelectTrigger aria-labelledby={targetLabelId} data-testid="device-files-destination" className="w-full min-w-0 data-[size=default]:h-11 sm:max-w-80 sm:data-[size=default]:h-9">
                    <SelectValue placeholder={t("files.destinationPlaceholder")} />
                  </SelectTrigger>
                  <SelectContent align="start">
                    {choices.map(({ value, label }) => (
                      <SelectItem key={value} value={value} className="max-sm:min-h-11" title={label}>
                        <span className="truncate">{label}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {targets.isError && (
                <div className="flex flex-wrap items-center gap-2">
                  <FieldError>{t("files.destinationError")}</FieldError>
                  <Button type="button" variant="ghost" className={actionSize} disabled={targets.isFetching} onClick={() => { void targets.refetch() }}>{t("files.retry")}</Button>
                </div>
              )}
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <input ref={fileInput} type="file" hidden multiple data-testid="device-files-source" onChange={(event) => pickSource(event, false)} />
              <input ref={folderInput} type="file" hidden webkitdirectory="" multiple data-testid="device-files-folder" onChange={(event) => pickSource(event, true)} />
              <p className="text-sm text-muted-foreground max-sm:hidden">{t(dragging ? "files.dropNow" : "files.drop")}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" className={actionSize} disabled={sending} onClick={() => fileInput.current?.click()}>
                  <FileIcon aria-hidden="true" />
                  {t("files.choose")}
                </Button>
                {canPickFolder && (
                  <Button type="button" variant="outline" className={actionSize} disabled={sending} onClick={() => folderInput.current?.click()}>
                    <Folder aria-hidden="true" />
                    {t("files.chooseFolder")}
                  </Button>
                )}
              </div>
              {queue.length > 0 && (
                <ul className="flex min-w-0 flex-col gap-2" data-testid="device-files-queue">
                  {queue.map(({ key, source, step, error }) => {
                    const SourceIcon = step !== "queued" ? LoaderCircle : source.kind === "folder" ? Archive : FileIcon
                    return (
                      <li key={key} className="flex min-w-0 items-center gap-2 rounded-lg bg-muted px-2 py-1">
                        <SourceIcon aria-hidden="true" className={cn("size-4 shrink-0 text-muted-foreground", step !== "queued" && "motion-safe:animate-spin")} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium" title={source.name}>{source.name}</div>
                          <div className="text-xs text-muted-foreground">
                            {source.kind === "folder" && `${t("files.folderZip")} · `}{formatAttachmentSize(source.size)} · {step === "sending" && progress ? t("files.uploading", { percent: progress.percent }) : t(step === "preparing" ? "files.preparing" : "files.queued")}
                          </div>
                          {error && <FieldError>{describe(error)}</FieldError>}
                        </div>
                        <IconButton type="button" variant="ghost" className={actionSize} disabled={sending} tooltip={t("files.removeAria", { name: source.name })} onClick={() => { setQueue(queue.filter((item) => item.key !== key)); setSendStatus(null) }}>
                          <X aria-hidden="true" />
                        </IconButton>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2">
            <p className="min-w-0 flex-1 text-xs leading-relaxed text-muted-foreground">
              {t(canPickFolder ? "files.limitFolders" : "files.limit", { size: DEVICE_FILE_LIMIT })}
            </p>
            {sending && (
              <Button type="button" variant="ghost" className={actionSize} onClick={() => stopSending.current?.abort()}>{t("files.stop")}</Button>
            )}
            <Button type="submit" className={actionSize} data-testid="device-files-send" disabled={queue.length === 0 || !destination || sending}>
              {sending ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /> : <ArrowUp aria-hidden="true" />}
              {progress ? (progress.total > 1 ? t("files.sendingCount", progress) : t("files.sending"))
                : queue.length > 1 ? t("files.sendCount", { count: queue.length }) : t("files.send")}
            </Button>
          </div>
        </form>
        <TransferFeedback feedback={sendStatus} />
      </section>

      <section aria-labelledby={inboxTitleId} className="flex min-w-0 flex-col gap-4" data-testid="device-files-inbox">
        <header className="flex items-start justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <h2 id={inboxTitleId} className="text-base font-semibold">{t("files.inboxTitle")}</h2>
            <p className="text-sm text-muted-foreground">{t("files.inboxDesc")}</p>
          </div>
          <Button type="button" variant="ghost" className={`${actionSize} shrink-0`} data-testid="device-files-refresh" onClick={() => { void inbox.refetch(); void targets.refetch() }}>
            <RefreshCw aria-hidden="true" />
            {t("files.refresh")}
          </Button>
        </header>
        {inbox.isError && !!inbox.data?.length && <FieldError>{t("files.inboxRefreshError")}</FieldError>}
        <div className="min-h-24 rounded-xl border">
          {inbox.isPending ? (
            <div className="flex min-h-24 items-center gap-4 p-4" aria-label={t("files.inboxLoading")}>
              <Skeleton className="size-9 shrink-0" />
              <div className="min-w-0 flex-1 space-y-2">
                <Skeleton className="h-4 w-36 max-w-full" />
                <Skeleton className="h-3 w-48 max-w-full" />
              </div>
              <Skeleton className="size-9 shrink-0" />
            </div>
          ) : inbox.data?.length ? (
            <ul className="divide-y divide-border">
              {inbox.data.map((file) => {
                const active = downloading?.id === file.id
                return (
                  <li key={file.id} className="flex min-h-24 items-center gap-4 p-4">
                    <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                      {file.name.toLowerCase().endsWith(".zip") ? <Archive aria-hidden="true" className="size-4" /> : <FileIcon aria-hidden="true" className="size-4" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium" title={file.name}>{file.name}</div>
                      <div className="mt-1 flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
                        <span>{formatAttachmentSize(file.size)}</span>
                        {file.sourceMachineId && <span>{t("files.from", { device: deviceName(file.sourceMachineId) })}</span>}
                        {active ? <span>{t("files.downloading", { percent: downloading.percent })}</span>
                          : <time dateTime={new Date(file.expiresAtMs).toISOString()}>{t("files.expires", { time: dateTime.format(file.expiresAtMs) })}</time>}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <IconButton
                        type="button"
                        variant="outline"
                        className={actionSize}
                        tooltip={t("files.downloadAria", { name: file.name })}
                        aria-busy={active}
                        data-testid="device-files-download"
                        disabled={downloading !== null}
                        onClick={() => { void download(file) }}
                      >
                        {active
                          ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
                          : <Download aria-hidden="true" />}
                      </IconButton>
                      <IconButton
                        type="button"
                        variant="ghost"
                        className={actionSize}
                        tooltip={t("files.deleteAria", { name: file.name })}
                        disabled={active}
                        onClick={() => { setDeleteError(null); setDeleting(file) }}
                      >
                        <Trash2 aria-hidden="true" />
                      </IconButton>
                    </div>
                  </li>
                )
              })}
            </ul>
          ) : (
            <div className="flex min-h-24 items-center gap-4 p-4">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <Inbox aria-hidden="true" className="size-4" />
              </div>
              {inbox.isError ? <FieldError>{t("files.inboxError")}</FieldError> : (
                <div className="min-w-0">
                  <p className="text-sm font-medium">{t("files.empty")}</p>
                  <p className="text-sm text-muted-foreground">{t("files.emptyDesc")}</p>
                </div>
              )}
            </div>
          )}
        </div>
        <TransferFeedback feedback={downloadStatus} />
      </section>
      <DeviceFilesSent scopeId={scopeId} deviceName={deviceName} />
      <ConfirmDialog
        alert
        open={deleting !== null}
        onOpenChange={(open) => { if (!open && !deletePending) setDeleting(null) }}
        title={t("files.deleteTitle", { name: deleting?.name ?? "" })}
        description={t("files.deleteDesc")}
        cancelLabel={t("files.cancel")}
        confirmLabel={t("files.delete")}
        loadingLabel={t("files.deleting")}
        loading={deletePending}
        error={deleteError}
        onConfirm={() => { void confirmDelete() }}
      />
    </>
  )
}

export function DeviceFiles() {
  const t = useT()
  const origin = useCommunityMutationOrigin()
  const online = useCommunityOnlineAccount()
  const active = useConversationActivity()
  const preview = useCommunityPreviewNavigation()
  const scopeId = origin.registry?.scopeId

  return (
    <div className="flex min-w-0 flex-col gap-8" data-testid="device-files">
      {active && online && scopeId && !preview ? (
        <DeviceFileTransfers key={scopeId} scopeId={scopeId} />
      ) : (
        <p className="text-sm text-muted-foreground">{t("files.unavailable")}</p>
      )}
    </div>
  )
}
