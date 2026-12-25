"use client"

import { useId, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { File as FileIcon, Trash2 } from "@/components/icons/lucide"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { IconButton } from "@/components/ui/icon-button"
import { useCommunityMutationOrigin } from "@/hooks/community/community-origin"
import { useCommunityViewSource } from "@/hooks/community/use-community-view-source"
import { formatAttachmentSize } from "@/lib/community/media/attachment-presentation"
import { ApiError, isAbortError } from "@/lib/errors"
import { useI18n } from "@/lib/i18n"
import { DEVICE_FILES_API, DEVICE_FILE_TIMEOUT_MS, deviceFileSentSchema, type DeviceFileEntry } from "./device-files-transfer"

/** Hidden until something has been sent, so a first visit stays about sending and receiving. */
export function DeviceFilesSent({ scopeId, deviceName }: { scopeId: string; deviceName: (id: string) => string }) {
  const { t, locale } = useI18n()
  const origin = useCommunityMutationOrigin()
  const view = useCommunityViewSource("device-files-sent")
  const titleId = useId()
  const [removing, setRemoving] = useState<DeviceFileEntry | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const sent = useQuery({
    queryKey: ["device-files", scopeId, "sent"],
    queryFn: async ({ signal }) => deviceFileSentSchema.parse(await origin.fetch<unknown>(`${DEVICE_FILES_API}/sent`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(DEVICE_FILE_TIMEOUT_MS)]),
    })).files,
    gcTime: 0,
    retry: false,
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  })

  async function takeBack() {
    if (!removing || pending) return
    const lease = view.tryCapture()
    if (!lease) return
    setPending(true)
    setError(null)
    try {
      await origin.fetch(`${DEVICE_FILES_API}/${encodeURIComponent(removing.id)}`, {
        method: "DELETE", signal: lease.signal, assertActive: lease.assertOwner,
      }).catch((failure: unknown) => {
        // Already expired or deleted by the other device.
        if (!(failure instanceof ApiError && failure.status === 404)) throw failure
      })
      setRemoving(null)
      void sent.refetch()
    } catch (failure) {
      if (lease.signal.aborted || isAbortError(failure)) return
      setError(t("files.deleteError"))
    } finally {
      if (!lease.signal.aborted) setPending(false)
    }
  }

  if (!sent.data?.length) return null
  const dateTime = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" })
  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-4" data-testid="device-files-sent">
      <header className="min-w-0 space-y-1">
        <h2 id={titleId} className="text-base font-semibold">{t("files.sentTitle")}</h2>
        <p className="text-sm text-muted-foreground">{t("files.sentDesc")}</p>
      </header>
      <ul className="divide-y divide-border rounded-xl border">
        {sent.data.map((file) => (
          <li key={file.id} className="flex min-w-0 items-center gap-4 p-4">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
              <FileIcon aria-hidden="true" className="size-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium" title={file.name}>{file.name}</div>
              <div className="mt-1 flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
                <span>{formatAttachmentSize(file.size)}</span>
                <span>{t("files.sentTo", { device: deviceName(file.targetMachineId) })}</span>
                <span>{file.downloadedAtMs
                  ? t("files.sentDownloaded", { time: dateTime.format(file.downloadedAtMs) })
                  : t("files.sentWaiting")}</span>
              </div>
            </div>
            <IconButton
              type="button"
              variant="ghost"
              className="max-sm:min-h-11 max-sm:min-w-11"
              tooltip={t("files.takeBackAria", { name: file.name })}
              onClick={() => { setError(null); setRemoving(file) }}
            >
              <Trash2 aria-hidden="true" />
            </IconButton>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        alert
        open={removing !== null}
        onOpenChange={(open) => { if (!open && !pending) setRemoving(null) }}
        title={t("files.takeBackTitle", { name: removing?.name ?? "" })}
        description={t("files.takeBackDesc")}
        cancelLabel={t("files.cancel")}
        confirmLabel={t("files.takeBack")}
        loadingLabel={t("files.takingBack")}
        loading={pending}
        error={error}
        onConfirm={() => { void takeBack() }}
      />
    </section>
  )
}
