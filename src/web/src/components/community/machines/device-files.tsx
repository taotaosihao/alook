"use client"

import { useId, useRef, useState, type ChangeEvent, type SubmitEvent } from "react"
import { useQuery } from "@tanstack/react-query"
import { Archive, ArrowUp, Download, FileIcon, Folder, Inbox, LoaderCircle, RefreshCw, X } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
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
import { fileSaveMessage, saveFile } from "@/lib/file-save"
import { useCommunityPreviewNavigation } from "../shell/community-preview-navigation"
import {
  DEVICE_FILES_API,
  DEVICE_FILE_CONTENT_TYPE,
  DEVICE_FILE_LIMIT,
  DEVICE_FILE_TIMEOUT_MS,
  WEB_DEVICE_FILE_TARGET,
  DeviceFileError,
  deviceFileInboxSchema,
  deviceFileTargetsSchema,
  downloadDeviceFile,
  prepareDeviceFile,
  selectDeviceFileSource,
  sentDeviceFileSchema,
  type WebInboxFile,
  type DeviceFileSource,
} from "./device-files-transfer"

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })
const actionSize = "max-sm:min-h-11 max-sm:min-w-11"

type Feedback = { text: string; error?: boolean }

function TransferFeedback({ feedback }: { feedback: Feedback | null }) {
  if (!feedback) return null
  if (feedback.error) return <FieldError>{feedback.text}</FieldError>
  return <p role="status" className="text-sm text-muted-foreground">{feedback.text}</p>
}

function DeviceFileTransfers({ scopeId }: { scopeId: string }) {
  const origin = useCommunityMutationOrigin()
  const view = useCommunityViewSource("device-files")
  const canPickFolder = useHydratedClient() && "webkitdirectory" in HTMLInputElement.prototype
  const sendTitleId = useId()
  const targetLabelId = useId()
  const inboxTitleId = useId()
  const fileInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const sendLock = useRef(false)
  const downloadLock = useRef(false)
  const [targetId, setTargetId] = useState<string | null>(null)
  const [source, setSource] = useState<DeviceFileSource | null>(null)
  const [sendStatus, setSendStatus] = useState<Feedback | null>(null)
  const [sendStep, setSendStep] = useState<"preparing" | "sending" | null>(null)
  const [downloading, setDownloading] = useState<string | null>(null)
  const [downloadStatus, setDownloadStatus] = useState<Feedback | null>(null)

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
  })
  const names = new Map<string, number>()
  for (const { name } of targets.data ?? []) names.set(name, (names.get(name) ?? 0) + 1)
  const choices = (targets.data ?? []).map(({ id, name }) => ({
    value: id,
    label: names.get(name) === 1 ? name : `${name} · ${id.slice(-6)}`,
  }))
  const destination = choices.find(({ value }) => value === targetId)
  const sending = sendStep !== null

  function pickSource(event: ChangeEvent<HTMLInputElement>, folder: boolean) {
    const files = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = ""
    if (files.length === 0) return
    try {
      setSource(selectDeviceFileSource(files, folder))
      setSendStatus(null)
    } catch (error) {
      setSource(null)
      setSendStatus({ error: true, text: error instanceof Error ? error.message : "Couldn’t select this file. Try again." })
    }
  }

  async function send(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!source || !destination || sendLock.current) return
    const lease = view.tryCapture()
    if (!lease) return
    const { token } = origin.begin()
    sendLock.current = true
    setSendStatus(null)
    setSendStep("preparing")
    let posted = false
    try {
      const { bytes, hash } = await prepareDeviceFile(source, lease.assertOwner)
      const target = destination.value
      const query = new URLSearchParams({ target, name: source.name, sha256: hash })
      setSendStep("sending")
      posted = true
      const { file } = sentDeviceFileSchema.parse(await origin.request<unknown>(token, `${DEVICE_FILES_API}/send?${query}`, {
        method: "POST",
        body: bytes,
        headers: { "Content-Type": DEVICE_FILE_CONTENT_TYPE },
        redirect: "error",
        signal: AbortSignal.any([lease.signal, AbortSignal.timeout(DEVICE_FILE_TIMEOUT_MS)]),
        assertActive: lease.assertOwner,
      }))
      if (file.name !== source.name || file.size !== source.size || file.sha256 !== hash || file.targetMachineId !== target) {
        throw new Error("Mismatched transfer receipt")
      }
      setSource(null)
      setSendStatus({ text: `Sent to ${destination.label}` })
      if (target === WEB_DEVICE_FILE_TARGET) void inbox.refetch()
    } catch (error) {
      if (lease.signal.aborted || isAbortError(error)) return
      if (error instanceof ApiError && error.status === 404) {
        setTargetId(null)
        void targets.refetch()
        setSendStatus({ error: true, text: "This destination is unavailable. Choose another device." })
      } else {
        const text = error instanceof DeviceFileError ? error.message
          : error instanceof ApiError && error.status === 413 ? `Choose a file up to ${DEVICE_FILE_LIMIT}.`
          : posted ? "Couldn’t confirm the send. Check the destination inbox before retrying."
          : "Couldn’t read the selection. Choose the file or folder again."
        setSendStatus({ error: true, text })
      }
    } finally {
      sendLock.current = false
      if (!lease.signal.aborted) setSendStep(null)
    }
  }

  async function download(file: WebInboxFile) {
    if (downloadLock.current) return
    const lease = view.tryCapture()
    if (!lease) return
    downloadLock.current = true
    setDownloading(file.id)
    setDownloadStatus(null)
    try {
      const result = await origin.run(async (options) => {
        const signal = options.signal ? AbortSignal.any([options.signal, lease.signal]) : lease.signal
        const blob = await downloadDeviceFile(file, { ...options, signal })
        lease.assertOwner()
        return saveFile(blob, file.name, { signal })
      })
      const message = fileSaveMessage(result)
      if (message) setDownloadStatus({ text: message, error: result.status === "error" })
    } catch (error) {
      if (lease.signal.aborted || isAbortError(error)) return
      setDownloadStatus({ error: true, text: error instanceof DeviceFileError ? error.message : "Couldn’t download this file. Try again." })
    } finally {
      downloadLock.current = false
      if (!lease.signal.aborted) setDownloading(null)
    }
  }

  const SourceIcon = source?.kind === "folder" ? Archive : FileIcon
  return (
    <>
      <section aria-labelledby={sendTitleId} className="flex min-w-0 flex-col gap-4">
        <header className="space-y-1">
          <h2 id={sendTitleId} className="text-base font-semibold">Send a file</h2>
          <p className="text-sm text-muted-foreground">Send to a paired device or your Web / Desktop inbox.</p>
        </header>
        <form onSubmit={send} className="rounded-xl border bg-card">
          <div className="flex min-w-0 flex-col gap-4 p-4">
            <div className="flex min-w-0 flex-col gap-2">
              <Label id={targetLabelId}>Destination</Label>
              {targets.isPending ? (
                <Skeleton className="h-11 w-full sm:h-9 sm:max-w-80" aria-label="Loading destinations" />
              ) : (
                <Select items={choices} value={destination?.value ?? null} onValueChange={setTargetId} disabled={sending || choices.length === 0}>
                  <SelectTrigger aria-labelledby={targetLabelId} data-testid="device-files-destination" className="w-full min-w-0 data-[size=default]:h-11 sm:max-w-80 sm:data-[size=default]:h-9">
                    <SelectValue placeholder="Choose a destination" />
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
                  <FieldError>Couldn’t load destinations.</FieldError>
                  <Button type="button" variant="ghost" className={actionSize} disabled={targets.isFetching} onClick={() => { void targets.refetch() }}>Retry destinations</Button>
                </div>
              )}
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <input ref={fileInput} type="file" hidden data-testid="device-files-source" onChange={(event) => pickSource(event, false)} />
              <input ref={folderInput} type="file" hidden webkitdirectory="" multiple data-testid="device-files-folder" onChange={(event) => pickSource(event, true)} />
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" className={actionSize} disabled={sending} onClick={() => fileInput.current?.click()}>
                  <FileIcon aria-hidden="true" />
                  Choose file
                </Button>
                {canPickFolder && (
                  <Button type="button" variant="outline" className={actionSize} disabled={sending} onClick={() => folderInput.current?.click()}>
                    <Folder aria-hidden="true" />
                    Choose folder
                  </Button>
                )}
              </div>
              {source && (
                <div className="flex min-w-0 items-center gap-2 rounded-lg bg-muted px-2 py-1">
                  <SourceIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium" title={source.name}>{source.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {source.kind === "folder" && "Folder ZIP · "}{formatAttachmentSize(source.size)}
                    </div>
                  </div>
                  <IconButton type="button" variant="ghost" className={actionSize} disabled={sending} tooltip="Remove selected file" onClick={() => { setSource(null); setSendStatus(null) }}>
                    <X aria-hidden="true" />
                  </IconButton>
                </div>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2">
            <p className="min-w-0 flex-1 text-xs leading-relaxed text-muted-foreground">
              {DEVICE_FILE_LIMIT} per transfer. {canPickFolder ? "Folders are sent as ZIP files." : "To send a folder, choose a ZIP file."}
            </p>
            <Button type="submit" className={actionSize} data-testid="device-files-send" disabled={!source || !destination || sending}>
              {sending ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /> : <ArrowUp aria-hidden="true" />}
              {sendStep === "preparing" ? "Preparing…" : sendStep === "sending" ? "Sending…" : source?.kind === "folder" ? "Send ZIP" : "Send file"}
            </Button>
          </div>
        </form>
        <TransferFeedback feedback={sendStatus} />
      </section>

      <section aria-labelledby={inboxTitleId} className="flex min-w-0 flex-col gap-4" data-testid="device-files-inbox">
        <header className="flex items-start justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <h2 id={inboxTitleId} className="text-base font-semibold">Inbox</h2>
            <p className="text-sm text-muted-foreground">Files sent to Web / Desktop are available here for 24 hours.</p>
          </div>
          <Button type="button" variant="ghost" className={`${actionSize} shrink-0`} data-testid="device-files-refresh" disabled={inbox.isFetching} onClick={() => { void inbox.refetch(); void targets.refetch() }}>
            <RefreshCw aria-hidden="true" />
            Refresh
          </Button>
        </header>
        {inbox.isError && !!inbox.data?.length && <FieldError>Couldn’t refresh the inbox. Try again.</FieldError>}
        <div className="min-h-24 rounded-xl border" aria-busy={inbox.isFetching}>
          {inbox.isPending ? (
            <div className="flex min-h-24 items-center gap-4 p-4" aria-label="Loading inbox">
              <Skeleton className="size-9 shrink-0" />
              <div className="min-w-0 flex-1 space-y-2">
                <Skeleton className="h-4 w-36 max-w-full" />
                <Skeleton className="h-3 w-48 max-w-full" />
              </div>
              <Skeleton className="size-9 shrink-0" />
            </div>
          ) : inbox.data?.length ? (
            <ul className="divide-y divide-border">
              {inbox.data.map((file) => (
                <li key={file.id} className="flex min-h-24 items-center gap-4 p-4">
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                    {file.name.toLowerCase().endsWith(".zip") ? <Archive aria-hidden="true" className="size-4" /> : <FileIcon aria-hidden="true" className="size-4" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium" title={file.name}>{file.name}</div>
                    <div className="mt-1 flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
                      <span>{formatAttachmentSize(file.size)}</span>
                      <span>Expires <time dateTime={new Date(file.expiresAtMs).toISOString()}>{dateTime.format(file.expiresAtMs)}</time></span>
                    </div>
                  </div>
                  <IconButton
                    type="button"
                    variant="outline"
                    className={`${actionSize} shrink-0`}
                    tooltip={`Download ${file.name}`}
                    aria-busy={downloading === file.id}
                    data-testid="device-files-download"
                    disabled={downloading !== null}
                    onClick={() => { void download(file) }}
                  >
                    {downloading === file.id
                      ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
                      : <Download aria-hidden="true" />}
                  </IconButton>
                </li>
              ))}
            </ul>
          ) : (
            <div className="flex min-h-24 items-center gap-4 p-4">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <Inbox aria-hidden="true" className="size-4" />
              </div>
              {inbox.isError ? <FieldError>Couldn’t load the inbox. Refresh to try again.</FieldError> : (
                <div className="min-w-0">
                  <p className="text-sm font-medium">No files yet</p>
                  <p className="text-sm text-muted-foreground">Choose Web / Desktop when sending a file from another device.</p>
                </div>
              )}
            </div>
          )}
        </div>
        <TransferFeedback feedback={downloadStatus} />
      </section>
    </>
  )
}

export function DeviceFiles() {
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
        <p className="text-sm text-muted-foreground">Open Alook with an active account to send and receive files.</p>
      )}
    </div>
  )
}
