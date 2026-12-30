"use client"

import { useState } from "react"
import { toast } from "sonner"
import { ArrowLeft, Copy, Download, ExternalLink, Eye, FileText, Folder, Loader2, RefreshCw, X } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { IconButton } from "@/components/ui/icon-button"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  isPreviewableTextFile,
  useRemoteFileDownloader,
  useRemoteFiles,
  useRemoteTextPreview,
} from "@/hooks/community/use-terminal-preview"
import { openExternalLink } from "@/lib/external-link"
import { tid } from "@/lib/community/testids"
import { useT } from "@/lib/i18n"
import { cn } from "@/lib/utils"
import { RemoteTextPreviewBody } from "./remote-text-preview"

const PANEL_HEIGHT = "h-[38dvh] max-h-96"

const ERROR_KEYS = {
  loading: "chat.terminal.filesLoading",
  not_found: "chat.terminal.filesNotFound",
  outside_workspace: "chat.terminal.filesOutside",
  too_large: "chat.terminal.filesTooLarge",
  app_limit: "chat.terminal.filesAppLimit",
  unreachable: "chat.terminal.unreachable",
  not_configured: "chat.terminal.notConfigured",
  offline: "chat.terminal.offline",
  upgrade: "chat.terminal.upgrade",
  failed: "chat.terminal.filesFailed",
} as const

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`
  return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function parentPathOf(currentPath: string, rootPath: string): string | undefined {
  if (currentPath === rootPath) return undefined
  const idx = currentPath.lastIndexOf("/")
  if (idx <= 0) return rootPath
  const parent = currentPath.slice(0, idx)
  return parent.length < rootPath.length ? rootPath : parent
}

export function RemoteFilesPanel({
  botId,
  botName,
  channelId,
}: {
  botId: string
  botName: string
  channelId: string
}) {
  const t = useT()
  const [currentPath, setCurrentPath] = useState<string | undefined>(undefined)
  const { state, refetch } = useRemoteFiles(botId, channelId, currentPath, true)
  const {
    downloadFile,
    openPathInBrowser,
    cancelDownload,
    downloadingPath,
    downloadProgress,
    browserDownloadLink,
    clearBrowserDownloadLink,
    downloadError,
  } = useRemoteFileDownloader(botId, channelId)
  const { preview, loadingPath, previewError, openTextPreview, closePreview } = useRemoteTextPreview(botId, channelId)
  const progressPercent = downloadProgress && downloadProgress.total && downloadProgress.total > 0
    ? Math.min(100, Math.floor((downloadProgress.received / downloadProgress.total) * 100))
    : null
  const activeError = downloadError ?? previewError

  const listing = state.state === "list" ? state : null
  const parentPath = listing ? parentPathOf(listing.currentPath, listing.rootPath) : undefined

  if (preview) {
    return (
      <div data-testid={tid.terminalFilesPanel} className="flex flex-col">
        <RemoteTextPreviewBody
          preview={preview}
          onBack={closePreview}
          onDownload={() => { void downloadFile(preview.path) }}
          viewportClassName={PANEL_HEIGHT}
        />
      </div>
    )
  }

  return (
    <div data-testid={tid.terminalFilesPanel} className="flex flex-col">
      <div className="flex items-center gap-1.5 border-b border-border/70 px-2.5 py-1 text-xs text-muted-foreground">
        <IconButton
          variant="ghost"
          size="icon-sm"
          className="size-7 shrink-0"
          tooltip={t("chat.terminal.filesUp")}
          disabled={!parentPath}
          onClick={() => { if (parentPath) setCurrentPath(parentPath) }}
        >
          <ArrowLeft className="size-3.5" />
        </IconButton>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground/85">
          {listing?.currentPath ?? currentPath ?? "."}
        </span>
        <IconButton
          variant="ghost"
          size="icon-sm"
          className="size-7 shrink-0"
          tooltip={t("chat.terminal.filesRefresh")}
          onClick={refetch}
        >
          <RefreshCw className="size-3.5" />
        </IconButton>
      </div>

      {browserDownloadLink && (
        <div role="status" className="flex flex-wrap items-center gap-1.5 border-b border-border/70 bg-muted/50 px-2.5 py-1.5 text-xs">
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground" title={browserDownloadLink.url}>
            {browserDownloadLink.filename} ({formatBytes(browserDownloadLink.size)})
          </span>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            className="h-6 gap-1 px-2 text-xs"
            onClick={() => { void openExternalLink(browserDownloadLink.url) }}
          >
            <ExternalLink className="size-3" aria-hidden="true" />
            {t("chat.terminal.filesOpenInBrowser")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="h-6 gap-1 px-2 text-xs"
            onClick={() => {
              void navigator.clipboard?.writeText(browserDownloadLink.url).then(() => {
                toast.success(t("chat.terminal.filesLinkCopied"))
              }).catch(() => undefined)
            }}
          >
            <Copy className="size-3" aria-hidden="true" />
            {t("chat.terminal.filesCopyLink")}
          </Button>
          <IconButton
            variant="ghost"
            size="icon-sm"
            className="size-6 shrink-0"
            tooltip={t("chat.terminal.hide")}
            onClick={clearBrowserDownloadLink}
          >
            <X className="size-3" />
          </IconButton>
        </div>
      )}

      {downloadProgress && (
        <div role="status" className="border-b border-border/70 bg-muted/40 px-3 py-1.5 text-xs">
          <div className="flex items-center gap-2">
            <Loader2 className="size-3 shrink-0 animate-spin text-foreground/70" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
              {downloadProgress.filename}
            </span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {formatBytes(downloadProgress.received)}
              {downloadProgress.total !== null ? ` / ${formatBytes(downloadProgress.total)}` : ""}
              {progressPercent !== null ? ` (${progressPercent}%)` : ""}
            </span>
            <IconButton
              variant="ghost"
              size="icon-sm"
              className="size-6 shrink-0"
              tooltip={t("chat.terminal.fileDownloadCancel")}
              onClick={cancelDownload}
            >
              <X className="size-3" />
            </IconButton>
          </div>
          <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-border/60">
            <div
              className="h-full w-full origin-left rounded-full bg-foreground/80 transition-transform duration-150"
              style={{ transform: `scaleX(${(progressPercent ?? 100) / 100})` }}
            />
          </div>
        </div>
      )}

      {activeError && (
        <p role="alert" className="border-b border-border/70 bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
          {t(ERROR_KEYS[activeError as keyof typeof ERROR_KEYS] ?? "chat.terminal.filesFailed", { name: botName })}
        </p>
      )}

      {listing ? (
        listing.entries.length === 0 ? (
          <p role="status" className="grid place-items-center px-3 py-6 text-center text-sm text-muted-foreground">
            {t("chat.terminal.filesEmpty")}
          </p>
        ) : (
          <ScrollArea viewportClassName={cn(PANEL_HEIGHT, "overscroll-contain")}>
            <ul className="divide-y divide-border/40 px-1.5 py-1">
              {listing.entries.map((entry) => {
                const isBusy = downloadingPath === entry.path || loadingPath === entry.path
                const previewable = entry.kind === "file" && isPreviewableTextFile(entry.name)
                return (
                  <li key={entry.path} className="flex items-center gap-1">
                    <button
                      type="button"
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => {
                        if (entry.kind === "dir") {
                          setCurrentPath(entry.path)
                        } else if (previewable) {
                          void openTextPreview(entry.path)
                        } else {
                          void downloadFile(entry.path)
                        }
                      }}
                    >
                      {entry.kind === "dir" ? (
                        <Folder className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                      ) : isBusy ? (
                        <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
                      ) : (
                        <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      )}
                      <span className="min-w-0 flex-1 truncate font-mono text-foreground">{entry.name}</span>
                      {entry.kind === "file" && (
                        <>
                          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                            {formatBytes(entry.size)}
                          </span>
                          {previewable ? (
                            <Eye className="size-3 shrink-0 text-muted-foreground/70" aria-hidden="true" />
                          ) : (
                            <Download className="size-3 shrink-0 text-muted-foreground/70" aria-hidden="true" />
                          )}
                        </>
                      )}
                    </button>
                    {entry.kind === "file" && (
                      <IconButton
                        variant="ghost"
                        size="icon-sm"
                        className="size-7 shrink-0 text-muted-foreground/70 hover:text-foreground"
                        tooltip={t("chat.terminal.filesOpenInBrowser")}
                        onClick={() => openPathInBrowser(entry.path, entry.name, entry.size)}
                      >
                        <ExternalLink className="size-3" />
                      </IconButton>
                    )}
                  </li>
                )
              })}
            </ul>
          </ScrollArea>
        )
      ) : (
        <p
          role="status"
          className={cn(
            "grid place-items-center px-3 py-6 text-center text-sm text-muted-foreground",
            state.state === "loading" && PANEL_HEIGHT,
          )}
        >
          {t(ERROR_KEYS[state.state as keyof typeof ERROR_KEYS] ?? "chat.terminal.filesFailed", { name: botName })}
        </p>
      )}
    </div>
  )
}
