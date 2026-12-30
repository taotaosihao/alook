"use client"

import { useState } from "react"
import rehypeSanitize from "rehype-sanitize"
import { Streamdown } from "streamdown"
import { ArrowLeft, Check, Copy, Download, X } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { IconButton } from "@/components/ui/icon-button"
import { ScrollArea } from "@/components/ui/scroll-area"
import type { RemoteTextPreviewData } from "@/hooks/community/use-terminal-preview"
import { tid } from "@/lib/community/testids"
import { useT } from "@/lib/i18n"
import { cjk } from "@/lib/streamdown-cjk"
import { cn } from "@/lib/utils"

function formatPreviewBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`
  return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function RemoteTextPreviewBody({
  preview,
  onBack,
  onClose,
  onDownload,
  viewportClassName,
}: {
  preview: RemoteTextPreviewData
  onBack?: () => void
  onClose?: () => void
  onDownload: () => void
  viewportClassName?: string
}) {
  const t = useT()
  const [rawMode, setRawMode] = useState(!preview.isMarkdown)
  const [copied, setCopied] = useState(false)

  const handleCopy = () => {
    void navigator.clipboard?.writeText(preview.text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    }).catch(() => undefined)
  }

  return (
    <div data-testid={tid.terminalFilePreview} className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1.5 border-b border-border/70 px-2.5 py-1.5 text-xs">
        {onBack && (
          <IconButton
            variant="ghost"
            size="icon-sm"
            className="size-7 shrink-0"
            tooltip={t("chat.terminal.filesPreviewBack")}
            onClick={onBack}
          >
            <ArrowLeft className="size-3.5" />
          </IconButton>
        )}
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground" title={preview.path}>
          {preview.filename}
        </span>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {formatPreviewBytes(preview.size)}
        </span>
        {preview.isMarkdown && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="h-6 shrink-0 px-2 text-xs"
            onClick={() => setRawMode((v) => !v)}
          >
            {t(rawMode ? "chat.terminal.filesPreviewRendered" : "chat.terminal.filesPreviewRaw")}
          </Button>
        )}
        <IconButton
          variant="ghost"
          size="icon-sm"
          className="size-7 shrink-0"
          tooltip={t(copied ? "chat.terminal.filesPreviewCopied" : "chat.terminal.filesPreviewCopy")}
          onClick={handleCopy}
        >
          {copied ? <Check className="size-3.5 text-status-online" /> : <Copy className="size-3.5" />}
        </IconButton>
        <IconButton
          variant="ghost"
          size="icon-sm"
          className="size-7 shrink-0"
          tooltip={t("chat.terminal.filesPreviewDownload")}
          onClick={onDownload}
        >
          <Download className="size-3.5" />
        </IconButton>
        {onClose && (
          <IconButton
            variant="ghost"
            size="icon-sm"
            className="size-7 shrink-0"
            tooltip={t("chat.terminal.hide")}
            onClick={onClose}
          >
            <X className="size-3.5" />
          </IconButton>
        )}
      </div>

      {preview.truncated && (
        <p role="status" className="border-b border-border/70 bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground">
          {t("chat.terminal.filesPreviewTruncated", {
            shown: formatPreviewBytes(preview.shownBytes),
            total: formatPreviewBytes(preview.size),
          })}
        </p>
      )}

      <ScrollArea viewportClassName={cn(viewportClassName ?? "h-[38dvh] max-h-96", "overscroll-contain")}>
        {preview.isMarkdown && !rawMode ? (
          <div className="prose prose-sm dark:prose-invert max-w-none wrap-break-word px-3.5 py-2.5 text-xs leading-relaxed">
            <Streamdown plugins={{ cjk }} rehypePlugins={[rehypeSanitize]}>
              {preview.text}
            </Streamdown>
          </div>
        ) : (
          <pre className="whitespace-pre-wrap wrap-break-word px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground/95">
            {preview.text}
          </pre>
        )}
      </ScrollArea>
    </div>
  )
}
