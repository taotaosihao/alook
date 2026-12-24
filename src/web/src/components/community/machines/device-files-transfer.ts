import { COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION } from "@alook/shared/community-contract"
import { z } from "zod"
import { hasAccountDeletionAuthTransition, redirectToSignIn, type ApiRequestOptions } from "@/lib/api/client"
import { ApiError, UnauthorizedError } from "@/lib/errors"
import { SESSION_ACCOUNT_HEADER, SESSION_ACCOUNT_MISMATCH_HEADER } from "@/lib/session-account"
import { isDeviceFileName, packDeviceFileFolder, readDeviceFileFolder, type DeviceFileFolder } from "./device-files-zip"

export const DEVICE_FILES_API = "/api/community/device-files"
export const WEB_DEVICE_FILE_TARGET = "web"
export const DEVICE_FILE_LIMIT = "16 MiB"
export const DEVICE_FILE_TIMEOUT_MS = 120_000
export const DEVICE_FILE_CONTENT_TYPE = "application/octet-stream"

const MAX_FILE_BYTES = 16 * 1024 * 1024
const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const deviceFileSchema = z.object({
  id: identifier,
  name: z.string().refine(isDeviceFileName),
  size: z.number().int().min(0).max(MAX_FILE_BYTES),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  targetMachineId: identifier,
  expiresAtMs: z.number().int().positive().max(8.64e15),
})
export const deviceFileTargetsSchema = z.object({
  targets: z.array(z.object({ id: identifier, name: z.string().min(1) })),
})
export const deviceFileInboxSchema = z.object({
  files: z.array(deviceFileSchema.extend({ targetMachineId: z.literal(WEB_DEVICE_FILE_TARGET) })),
})
export const sentDeviceFileSchema = z.object({ file: deviceFileSchema })

export type WebInboxFile = z.infer<typeof deviceFileSchema>
export type DeviceFileSource =
  | { kind: "file"; name: string; size: number; file: File }
  | ({ kind: "folder" } & DeviceFileFolder)

export class DeviceFileError extends Error {}

export function selectDeviceFileSource(files: readonly File[], folder: boolean): DeviceFileSource {
  if (folder) return { kind: "folder", ...readDeviceFileFolder(files, MAX_FILE_BYTES) }
  const file = files[0]
  if (!file || !isDeviceFileName(file.name)) throw new Error("Choose a file with a valid name.")
  if (file.size > MAX_FILE_BYTES) throw new Error(`Choose a file up to ${DEVICE_FILE_LIMIT}.`)
  return { kind: "file", name: file.name, size: file.size, file }
}

async function sha256(bytes: ArrayBuffer): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new DeviceFileError("Open Alook over HTTPS to verify files.")
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

export async function prepareDeviceFile(source: DeviceFileSource, assertActive: () => void) {
  const bytes = source.kind === "folder"
    ? await packDeviceFileFolder(source, assertActive)
    : await source.file.arrayBuffer()
  assertActive()
  if (bytes.byteLength !== source.size) throw new DeviceFileError("The selected file changed. Choose it again.")
  const hash = await sha256(bytes)
  assertActive()
  return { bytes, hash }
}

type DownloadOptions = Pick<ApiRequestOptions, "assertActive" | "authenticationAccount" | "onUnauthorized"> & { signal: AbortSignal }

export async function downloadDeviceFile(file: WebInboxFile, options: DownloadOptions): Promise<Blob> {
  const account = options.authenticationAccount
  if (!account) throw new DOMException("Missing file transfer owner", "AbortError")
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(DEVICE_FILE_TIMEOUT_MS)])
  const assertActive = () => {
    signal.throwIfAborted()
    options.assertActive?.()
  }
  const invalid = () => new DeviceFileError("File verification failed. Refresh the inbox and try again.")

  assertActive()
  const response = await fetch(`${DEVICE_FILES_API}/${encodeURIComponent(file.id)}/download`, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
    headers: {
      [COMMUNITY_CONTRACT_HEADER]: String(COMMUNITY_CONTRACT_VERSION),
      [SESSION_ACCOUNT_HEADER]: account,
    },
  })
  try {
    assertActive()
    if (response.status === 409 && response.headers.get(SESSION_ACCOUNT_MISMATCH_HEADER) === "1") {
      throw new DOMException("Request account no longer matches session", "AbortError")
    }
    if (response.status === 401) {
      if (hasAccountDeletionAuthTransition(account)) throw new UnauthorizedError()
      if (options.onUnauthorized && !await options.onUnauthorized()) {
        throw new DOMException("Retired authentication transition", "AbortError")
      }
      redirectToSignIn(account)
      throw new UnauthorizedError()
    }
    if (response.status === 404) throw new DeviceFileError("This file is unavailable. Refresh the inbox.")
    if (response.status === 502) throw invalid()
    if (!response.ok) throw new ApiError("Download failed", response.status)
    if (response.headers.get("X-Device-File-Size") !== String(file.size)
      || response.headers.get("X-Content-SHA256") !== file.sha256) throw invalid()

    const bytes = new Uint8Array(file.size)
    const reader = response.body?.getReader()
    let offset = 0
    try {
      while (reader) {
        const chunk = await reader.read()
        assertActive()
        if (chunk.done) break
        const end = offset + chunk.value.byteLength
        if (end > bytes.length) throw invalid()
        bytes.set(chunk.value, offset)
        offset = end
      }
    } finally {
      reader?.releaseLock()
    }
    if (offset !== bytes.length || await sha256(bytes.buffer) !== file.sha256) throw invalid()
    assertActive()
    return new Blob([bytes], { type: DEVICE_FILE_CONTENT_TYPE })
  } finally {
    await response.body?.cancel().catch(() => undefined)
  }
}
