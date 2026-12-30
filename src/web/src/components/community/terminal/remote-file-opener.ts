"use client"

import { createContext, useContext } from "react"

export interface RemoteFileOpenerContextValue {
  readonly openRemoteFile: (path: string) => Promise<boolean>
  readonly downloadingPath: string | null
}

/** Apart from its provider: messages on public pages use this too, and must not load the preview dialog. */
export const RemoteFileOpenerContext = createContext<RemoteFileOpenerContextValue | null>(null)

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

export function useRemoteFileOpener(): RemoteFileOpenerContextValue | null {
  return useContext(RemoteFileOpenerContext)
}
