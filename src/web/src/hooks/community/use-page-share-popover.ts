"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import {
  fetchPageShareState,
  updatePageShareState,
  type PageShareState,
} from "@/lib/community/media/open-artifact"
import { useT } from "@/lib/i18n"

export function usePageSharePopover(pageId: string) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [share, setShare] = useState<PageShareState | null>(null)
  const [loading, setLoading] = useState(false)
  const [pending, setPending] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const loadControllerRef = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
      loadControllerRef.current?.abort()
    }
  }, [])

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    setOpen(nextOpen)
    if (!nextOpen || share !== null || loading) return
    loadControllerRef.current?.abort()
    const controller = new AbortController()
    loadControllerRef.current = controller
    setLoading(true)
    setError(null)
    fetchPageShareState(pageId, { signal: controller.signal })
      .then((next) => {
        if (controller.signal.aborted) return
        setShare(next)
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setError(err instanceof Error && err.message ? err.message : t("chat.artifact.shareLoadFailed"))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
  }, [loading, pageId, share, t])

  const handleToggle = useCallback(async (nextPublic: boolean) => {
    setPending(true)
    setError(null)
    try {
      const updated = await updatePageShareState(pageId, nextPublic)
      setShare(updated)
      toast(nextPublic ? t("chat.artifact.publicOn") : t("chat.artifact.publicOff"))
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : t("chat.artifact.shareUpdateFailed")
      setError(message)
      toast.error(message)
    } finally {
      setPending(false)
    }
  }, [pageId, t])

  const handleCopy = useCallback(async () => {
    if (!share?.shareUrl) return
    try {
      await navigator.clipboard.writeText(share.shareUrl)
      setCopied(true)
      toast(t("chat.artifact.linkCopied"))
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error(t("chat.artifact.linkCopyFailed"))
    }
  }, [share?.shareUrl, t])

  return {
    open,
    share,
    loading,
    pending,
    copied,
    error,
    publicAccess: share?.publicAccess ?? false,
    shareUrl: share?.shareUrl ?? null,
    handleOpenChange,
    handleToggle,
    handleCopy,
  }
}
