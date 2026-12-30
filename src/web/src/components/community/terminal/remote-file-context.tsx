"use client"

import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import {
  isPreviewableTextFile,
  useRemoteFileDownloader,
  useRemoteTextPreview,
  type TerminalBot,
} from "@/hooks/community/use-terminal-preview"
import { RemoteTextPreviewBody } from "./remote-text-preview"

export interface RemoteFileOpenerContextValue {
  readonly openRemoteFile: (path: string) => Promise<boolean>
  readonly downloadingPath: string | null
}

const RemoteFileOpenerContext = createContext<RemoteFileOpenerContextValue | null>(null)

const FILE_EXT_RE = /\.(?:html?|md|markdown|txt|log|json|csv|tsv|pdf|png|jpe?g|gif|webp|svg|zip|tar|gz|tgz|mp3|wav|mp4|webm|tsx?|jsx?|py|sh|ya?ml|toml|xml|css)$/i
const ABSOLUTE_POSIX_PATH_RE = /^\/(?:root|home|srv|var|tmp|opt|data|Users)\/[^\s"'<>|]+$/

export function looksLikeRemoteFilePath(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 260 || /[\r\n\0]/.test(trimmed) || trimmed.includes("://")) return false
  if (trimmed.startsWith("/.dm/") || trimmed.startsWith("/.group/") || trimmed.startsWith("/.work/") || trimmed.startsWith("/.local/")) {
    return false
  }
  if (/^\/[^/]+#\d+\//.test(trimmed)) return false
  if (ABSOLUTE_POSIX_PATH_RE.test(trimmed)) return true
  if (FILE_EXT_RE.test(trimmed) && !/\s/.test(trimmed) && !trimmed.startsWith("-")) return true
  return false
}

export function RemoteFileOpenerProvider({
  channelId,
  bots,
  children,
}: {
  channelId: string
  bots: readonly TerminalBot[]
  children: ReactNode
}) {
  const primaryBotId = bots[0]?.userId
  const { downloadFile, downloadingPath } = useRemoteFileDownloader(primaryBotId, channelId)
  const { preview, loadingPath, openTextPreview, closePreview } = useRemoteTextPreview(primaryBotId, channelId)

  const openRemoteFile = useCallback(async (requestedPath: string): Promise<boolean> => {
    if (isPreviewableTextFile(requestedPath)) {
      return openTextPreview(requestedPath)
    }
    return downloadFile(requestedPath)
  }, [downloadFile, openTextPreview])

  const activeBusyPath = downloadingPath ?? loadingPath
  const value = useMemo<RemoteFileOpenerContextValue | null>(
    () => (primaryBotId ? { openRemoteFile, downloadingPath: activeBusyPath } : null),
    [activeBusyPath, openRemoteFile, primaryBotId],
  )
  return (
    <RemoteFileOpenerContext.Provider value={value}>
      {children}
      <Dialog open={Boolean(preview)} onOpenChange={(open) => { if (!open) closePreview() }}>
        <DialogContent showCloseButton={false} className="max-w-3xl gap-0 overflow-hidden p-0 sm:max-w-3xl">
          <DialogTitle className="sr-only">{preview?.filename ?? ""}</DialogTitle>
          {preview && (
            <RemoteTextPreviewBody
              preview={preview}
              onClose={closePreview}
              onDownload={() => { void downloadFile(preview.path) }}
              viewportClassName="h-[70dvh] max-h-[75dvh]"
            />
          )}
        </DialogContent>
      </Dialog>
    </RemoteFileOpenerContext.Provider>
  )
}

export function useRemoteFileOpener(): RemoteFileOpenerContextValue | null {
  return useContext(RemoteFileOpenerContext)
}
