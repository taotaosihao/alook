"use client"

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type UIEvent } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import {
  isTauri,
  TerminalFilesResponseSchema,
  TerminalInputResponseSchema,
  TerminalPreviewResponseSchema,
  type TerminalFilesResponse,
  type TerminalInputKey,
} from "@alook/shared"
import { botsOptions, type BotsResourceResponse } from "@/lib/community/bots/bots"
import type { Member } from "@/lib/community/models/people"
import { ApiError } from "@/lib/errors"
import { downloadUrl, fetchAttachmentResponse, FILE_SAVE_MAX_BYTES, fileSaveMessage } from "@/lib/file-save"
import { openExternalLink } from "@/lib/external-link"
import { translate } from "@/lib/i18n/translate"
import { useCommunityMutationOrigin } from "./community-origin"

export type TerminalBot = Pick<Member, "userId" | "name">

const LIVE_MS = 1_000
const WAITING_MS = 3_000
const RETRY_MS = 5_000
const TIMEOUT_MS = 15_000

const terminalBotIds = (data: BotsResourceResponse) =>
  data.bots.filter((bot) => bot.runtime === "claude-ssh-tui").map((bot) => bot.id)

/** The terminals of this chat: my bots here that run Claude in tmux on another machine. */
export function useChatTerminal(channelId: string, members: readonly TerminalBot[]) {
  // The app shell keeps this list loaded. Opening a chat must not fetch it again.
  const { data: ids } = useQuery({ ...botsOptions(), enabled: false, select: terminalBotIds })
  const bots = useMemo(() => members.filter((member) => ids?.includes(member.userId)), [ids, members])
  const [openIn, setOpenIn] = useState<string | null>(null)
  const toggle = useCallback(() => setOpenIn((current) => (current === channelId ? null : channelId)), [channelId])
  return { bots, open: openIn === channelId && bots.length > 0, toggle: bots.length > 0 ? toggle : undefined }
}

/** Keeps the end of the screen in view until the reader scrolls up. */
export function useFollowEnd(screen: string) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  useLayoutEffect(() => {
    if (atEnd.current && viewportRef.current) viewportRef.current.scrollTop = viewportRef.current.scrollHeight
  }, [screen])
  const onScroll = useCallback(({ currentTarget }: UIEvent<HTMLElement>) => {
    atEnd.current = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 24
  }, [])
  return { viewportRef, onScroll }
}

export function useTerminalPreview(botId: string, channelId: string) {
  const origin = useCommunityMutationOrigin()
  const ownerUserId = origin.registry?.accountId
  const { data, error } = useQuery({
    queryKey: ["terminal-preview", ownerUserId, botId, channelId],
    queryFn: async ({ signal }) => TerminalPreviewResponseSchema.parse(await origin.fetch<unknown>(
      `/api/community/bots/${encodeURIComponent(botId)}/terminal-preview`,
      { method: "POST", body: JSON.stringify({ ownerUserId, channelId }), signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) },
    )),
    enabled: Boolean(ownerUserId),
    gcTime: 0,
    staleTime: 0,
    retry: false,
    refetchInterval: ({ state }) => (state.status === "error" ? RETRY_MS : state.data?.state === "live" ? LIVE_MS : WAITING_MS),
  })
  // An old screen must not pass for the live one.
  if (error) {
    const status = error instanceof ApiError ? error.status : 0
    return { state: status === 409 ? "upgrade" as const : status === 503 ? "offline" as const : "failed" as const }
  }
  return data ?? { state: "loading" as const }
}

export function useTerminalInput(botId: string, channelId: string) {
  const origin = useCommunityMutationOrigin()
  const ownerUserId = origin.registry?.accountId
  const queryClient = useQueryClient()
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const sendInput = useCallback(async (input: {
    readonly text?: string
    readonly key?: TerminalInputKey
    readonly submit?: boolean
  }): Promise<boolean> => {
    if (!ownerUserId || (input.text === undefined && input.key === undefined)) return false
    setSending(true)
    setError(null)
    try {
      const response = TerminalInputResponseSchema.parse(await origin.fetch<unknown>(
        `/api/community/bots/${encodeURIComponent(botId)}/terminal-input`,
        {
          method: "POST",
          body: JSON.stringify({
            ownerUserId,
            channelId,
            ...(input.text !== undefined ? { text: input.text } : {}),
            ...(input.key !== undefined ? { key: input.key } : {}),
            ...(input.submit !== undefined ? { submit: input.submit } : {}),
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        },
      ))
      if (response.state === "ok") {
        const queryKey = ["terminal-preview", ownerUserId, botId, channelId]
        if (response.screen !== undefined) {
          queryClient.setQueryData(queryKey, { state: "live", screen: response.screen })
        }
        setTimeout(() => {
          void queryClient.invalidateQueries({ queryKey })
        }, 350)
        return true
      }
      setError(response.state)
      return false
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0
      setError(status === 409 ? "upgrade" : status === 503 ? "offline" : "failed")
      return false
    } finally {
      setSending(false)
    }
  }, [botId, channelId, origin, ownerUserId, queryClient])

  return { sendInput, sending, error, clearError: () => setError(null) }
}

const FILE_DOWNLOAD_TIMEOUT_MS = 45_000

function triggerBrowserDownload(href: string, filename: string, revokeObjectUrl = false) {
  const link = document.createElement("a")
  link.href = href
  link.download = filename
  link.style.display = "none"
  document.body.appendChild(link)
  link.click()
  link.remove()
  if (revokeObjectUrl) {
    setTimeout(() => URL.revokeObjectURL(href), 30_000)
  }
}

function base64ToBlob(base64: string, contentType: string): Blob {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new Blob([bytes], { type: contentType })
}

export type RemoteFilesQueryState =
  | TerminalFilesResponse
  | { readonly state: "loading" | "offline" | "upgrade" | "failed" }

export function useRemoteFiles(botId: string, channelId: string, path: string | undefined, enabled: boolean): {
  readonly state: RemoteFilesQueryState
  readonly refetch: () => void
} {
  const origin = useCommunityMutationOrigin()
  const ownerUserId = origin.registry?.accountId
  const { data, error, refetch } = useQuery({
    queryKey: ["terminal-files", ownerUserId, botId, channelId, path ?? ""],
    queryFn: async ({ signal }) => TerminalFilesResponseSchema.parse(await origin.fetch<unknown>(
      `/api/community/bots/${encodeURIComponent(botId)}/terminal-files`,
      {
        method: "POST",
        body: JSON.stringify({
          ownerUserId,
          channelId,
          action: "list",
          ...(path ? { path } : {}),
        }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      },
    )),
    enabled: Boolean(ownerUserId) && enabled,
    gcTime: 30_000,
    staleTime: 5_000,
    retry: false,
  })
  const state: RemoteFilesQueryState = error
    ? { state: (error instanceof ApiError ? error.status : 0) === 409 ? "upgrade" : (error instanceof ApiError ? error.status : 0) === 503 ? "offline" : "failed" }
    : (data ?? { state: "loading" })
  return { state, refetch: () => { void refetch() } }
}

export interface RemoteFileDownloadProgress {
  readonly path: string
  readonly filename: string
  readonly received: number
  readonly total: number | null
}

function formatProgressBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`
  return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export interface RemoteFileBrowserLink {
  readonly filename: string
  readonly url: string
  readonly size: number
}

function toAbsoluteDownloadUrl(downloadPath: string): string {
  if (typeof window === "undefined" || !window.location?.origin || window.location.origin === "null") {
    return downloadPath
  }
  try {
    return new URL(downloadPath, window.location.origin).toString()
  } catch {
    return downloadPath
  }
}

export function useRemoteFileDownloader(botId: string | undefined, channelId: string) {
  const origin = useCommunityMutationOrigin()
  const ownerUserId = origin.registry?.accountId
  const [downloadingPath, setDownloadingPath] = useState<string | null>(null)
  const [downloadProgress, setDownloadProgress] = useState<RemoteFileDownloadProgress | null>(null)
  const [browserDownloadLink, setBrowserDownloadLink] = useState<RemoteFileBrowserLink | null>(null)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const cancelDownload = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
  }, [])

  const openInBrowser = useCallback((filename: string, downloadPath: string, size: number) => {
    const fullUrl = toAbsoluteDownloadUrl(downloadPath)
    setBrowserDownloadLink({ filename, url: fullUrl, size })
    void openExternalLink(fullUrl, {
      onError: () => {
        triggerBrowserDownload(downloadPath, filename)
      },
    })
    toast(filename, {
      description: translate("chat.terminal.filesOpenInBrowser"),
      action: {
        label: translate("chat.terminal.filesCopyLink"),
        onClick: () => {
          void navigator.clipboard?.writeText(fullUrl).then(() => {
            toast.success(translate("chat.terminal.filesLinkCopied"))
          }).catch(() => undefined)
        },
      },
    })
  }, [])

  const openPathInBrowser = useCallback((requestedPath: string, filename: string, size: number) => {
    if (!botId || !requestedPath.trim()) return
    const downloadPath = `/api/community/bots/${encodeURIComponent(botId)}/terminal-files/download?channelId=${encodeURIComponent(channelId)}&path=${encodeURIComponent(requestedPath)}`
    openInBrowser(filename, downloadPath, size)
  }, [botId, channelId, openInBrowser])

  const downloadFile = useCallback(async (requestedPath: string): Promise<boolean> => {
    if (!botId || !ownerUserId || !requestedPath.trim()) return false
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setDownloadingPath(requestedPath)
    setDownloadProgress(null)
    setDownloadError(null)
    let toastId: string | number | undefined
    try {
      const response = TerminalFilesResponseSchema.parse(await origin.fetch<unknown>(
        `/api/community/bots/${encodeURIComponent(botId)}/terminal-files`,
        {
          method: "POST",
          body: JSON.stringify({
            ownerUserId,
            channelId,
            action: "stat",
            path: requestedPath,
          }),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(FILE_DOWNLOAD_TIMEOUT_MS)]),
        },
      ))
      if (response.state === "stat") {
        const downloadPath = `/api/community/bots/${encodeURIComponent(botId)}/terminal-files/download?channelId=${encodeURIComponent(channelId)}&path=${encodeURIComponent(requestedPath)}`
        if (isTauri()) {
          if (response.size > FILE_SAVE_MAX_BYTES) {
            openInBrowser(response.filename, downloadPath, response.size)
            return true
          }
          const total = response.size
          setDownloadProgress({ path: requestedPath, filename: response.filename, received: 0, total })
          toastId = toast.loading(`${response.filename} · 0% (0 B / ${formatProgressBytes(total)})`)
          let lastUiUpdate = 0
          const saved = await downloadUrl(downloadPath, response.filename, {
            authenticationAccount: ownerUserId,
            signal: controller.signal,
            onProgress: ({ received, total: knownTotal }) => {
              const effectiveTotal = knownTotal ?? total
              const now = Date.now()
              if (now - lastUiUpdate < 120 && received < effectiveTotal) return
              lastUiUpdate = now
              setDownloadProgress({ path: requestedPath, filename: response.filename, received, total: effectiveTotal })
              const pct = effectiveTotal > 0 ? Math.min(100, Math.floor((received / effectiveTotal) * 100)) : 0
              toast.loading(`${response.filename} · ${pct}% (${formatProgressBytes(received)} / ${formatProgressBytes(effectiveTotal)})`, { id: toastId })
            },
          })
          if (saved.status === "cancelled") {
            if (toastId !== undefined) toast.dismiss(toastId)
            return false
          }
          if (saved.status !== "error") {
            const msg = fileSaveMessage(saved)
            if (msg) toast.success(msg, { id: toastId })
            else if (toastId !== undefined) toast.dismiss(toastId)
            return true
          }
          if (toastId !== undefined) toast.dismiss(toastId)
          openInBrowser(response.filename, downloadPath, response.size)
          return true
        }
        triggerBrowserDownload(downloadPath, response.filename)
        const startedMsg = fileSaveMessage({ status: "started" })
        if (startedMsg) toast.success(startedMsg)
        return true
      }
      if (response.state === "file") {
        const blob = base64ToBlob(response.dataBase64, response.contentType)
        const url = URL.createObjectURL(blob)
        triggerBrowserDownload(url, response.filename, true)
        return true
      }
      if (response.state === "device_file") {
        triggerBrowserDownload(
          `/api/community/device-files/${encodeURIComponent(response.fileId)}/download`,
          response.filename,
        )
        return true
      }
      setDownloadError(response.state)
      return false
    } catch (err) {
      if (toastId !== undefined) toast.dismiss(toastId)
      if (controller.signal.aborted) return false
      const status = err instanceof ApiError ? err.status : 0
      setDownloadError(status === 409 ? "upgrade" : status === 503 ? "offline" : "failed")
      return false
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      setDownloadingPath((current) => (current === requestedPath ? null : current))
      setDownloadProgress((current) => (current?.path === requestedPath ? null : current))
    }
  }, [botId, channelId, openInBrowser, origin, ownerUserId])

  return {
    downloadFile,
    openPathInBrowser,
    cancelDownload,
    downloadingPath,
    downloadProgress,
    browserDownloadLink,
    clearBrowserDownloadLink: () => setBrowserDownloadLink(null),
    downloadError,
    clearError: () => setDownloadError(null),
  }
}

const PREVIEWABLE_TEXT_EXT_RE = /\.(?:md|markdown|mdx|txt|log|json|jsonl|ndjson|ya?ml|toml|ini|conf|cfg|env|csv|tsv|xml|html?|css|scss|less|svg|jsx?|tsx?|mjs|cjs|py|rb|go|rs|java|kt|kts|swift|c|cc|cpp|cxx|h|hpp|sh|bash|zsh|fish|ps1|sql|graphql|gql|vue|svelte|astro|dockerfile|makefile|gitignore|editorconfig|lock)$/i
const PREVIEWABLE_TEXT_BASENAME_RE = /^(?:README|LICENSE|CHANGELOG|Makefile|Dockerfile|Procfile|Gemfile|Rakefile|Brewfile|Caddyfile|Vagrantfile|\.gitignore|\.env(?:\.[A-Za-z0-9._-]+)?)$/i
const MARKDOWN_EXT_RE = /\.(?:md|markdown|mdx)$/i

const TEXT_PREVIEW_FULL_MAX_BYTES = 1024 * 1024
const TEXT_PREVIEW_TRUNCATED_BYTES = 512 * 1024

export function isPreviewableTextFile(pathOrName: string): boolean {
  const base = pathOrName.trim().split("/").pop() ?? ""
  if (!base) return false
  return PREVIEWABLE_TEXT_EXT_RE.test(base) || PREVIEWABLE_TEXT_BASENAME_RE.test(base)
}

export function isMarkdownFile(pathOrName: string): boolean {
  const base = pathOrName.trim().split("/").pop() ?? ""
  return MARKDOWN_EXT_RE.test(base)
}

export interface RemoteTextPreviewData {
  readonly path: string
  readonly filename: string
  readonly text: string
  readonly size: number
  readonly shownBytes: number
  readonly truncated: boolean
  readonly isMarkdown: boolean
}

export function useRemoteTextPreview(botId: string | undefined, channelId: string) {
  const origin = useCommunityMutationOrigin()
  const ownerUserId = origin.registry?.accountId
  const [preview, setPreview] = useState<RemoteTextPreviewData | null>(null)
  const [loadingPath, setLoadingPath] = useState<string | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const closePreview = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    setPreview(null)
    setLoadingPath(null)
    setPreviewError(null)
  }, [])

  const openTextPreview = useCallback(async (requestedPath: string): Promise<boolean> => {
    if (!botId || !ownerUserId || !requestedPath.trim()) return false
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoadingPath(requestedPath)
    setPreviewError(null)
    try {
      const stat = TerminalFilesResponseSchema.parse(await origin.fetch<unknown>(
        `/api/community/bots/${encodeURIComponent(botId)}/terminal-files`,
        {
          method: "POST",
          body: JSON.stringify({
            ownerUserId,
            channelId,
            action: "stat",
            path: requestedPath,
          }),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(TIMEOUT_MS)]),
        },
      ))
      if (stat.state !== "stat") {
        setPreviewError(stat.state)
        return false
      }
      const truncated = stat.size > TEXT_PREVIEW_FULL_MAX_BYTES
      const maxBytes = truncated ? TEXT_PREVIEW_TRUNCATED_BYTES : stat.size
      const downloadPath = `/api/community/bots/${encodeURIComponent(botId)}/terminal-files/download?channelId=${encodeURIComponent(channelId)}&path=${encodeURIComponent(requestedPath)}`
      const headers: HeadersInit = truncated ? { Range: `bytes=0-${maxBytes - 1}` } : {}
      const res = truncated
        ? await fetch(downloadPath, {
            credentials: "same-origin",
            headers,
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(FILE_DOWNLOAD_TIMEOUT_MS)]),
          })
        : await fetchAttachmentResponse(downloadPath, {
            authenticationAccount: ownerUserId,
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(FILE_DOWNLOAD_TIMEOUT_MS)]),
          })
      if (!res.ok) {
        setPreviewError(res.status === 404 ? "not_found" : res.status === 403 ? "outside_workspace" : res.status === 503 ? "offline" : "failed")
        return false
      }
      const buf = await res.arrayBuffer()
      const text = new TextDecoder("utf-8", { fatal: false }).decode(buf)
      setPreview({
        path: requestedPath,
        filename: stat.filename,
        text,
        size: stat.size,
        shownBytes: buf.byteLength,
        truncated,
        isMarkdown: isMarkdownFile(stat.filename),
      })
      return true
    } catch (err) {
      if (controller.signal.aborted) return false
      const status = err instanceof ApiError ? err.status : 0
      setPreviewError(status === 409 ? "upgrade" : status === 503 ? "offline" : "failed")
      return false
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      setLoadingPath((current) => (current === requestedPath ? null : current))
    }
  }, [botId, channelId, origin, ownerUserId])

  return { preview, loadingPath, previewError, openTextPreview, closePreview }
}
