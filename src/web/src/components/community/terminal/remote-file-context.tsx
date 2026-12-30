"use client"

import { useCallback, useMemo, type ReactNode } from "react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import {
  isPreviewableTextFile,
  useRemoteFileDownloader,
  useRemoteTextPreview,
  type TerminalBot,
} from "@/hooks/community/use-terminal-preview"
import { RemoteFileOpenerContext, type RemoteFileOpenerContextValue } from "./remote-file-opener"
import { RemoteTextPreviewBody } from "./remote-text-preview"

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
