import { DEVICE_FILE_MAX_BYTES } from "@alook/shared"
import { COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION } from "@alook/shared/community-contract"
import { z } from "zod"
import { hasAccountDeletionAuthTransition, redirectToSignIn, type ApiRequestOptions } from "@/lib/api/client"
import { ApiError, UnauthorizedError } from "@/lib/errors"
import { SESSION_ACCOUNT_HEADER, SESSION_ACCOUNT_MISMATCH_HEADER } from "@/lib/session-account"
import { DeviceFileError } from "./device-files-error"
import { isDeviceFileName, packDeviceFileFolder, readDeviceFileFolder, type DeviceFileFolder } from "./device-files-zip"

export const DEVICE_FILES_API = "/api/community/device-files"
export const WEB_DEVICE_FILE_TARGET = "web"
/** Metadata requests only. */
export const DEVICE_FILE_TIMEOUT_MS = 120_000
const TRANSFER_TIMEOUT_MS = 30 * 60_000
const DEVICE_FILE_CONTENT_TYPE = "application/octet-stream"

const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const deviceFileSchema = z.object({
  id: identifier,
  name: z.string().refine(isDeviceFileName),
  size: z.number().int().min(0).max(DEVICE_FILE_MAX_BYTES),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  targetMachineId: identifier,
  expiresAtMs: z.number().int().positive().max(8.64e15),
  sourceMachineId: identifier.nullish(),
  downloadedAtMs: z.number().int().positive().max(8.64e15).nullish(),
})
export const deviceFileTargetsSchema = z.object({
  targets: z.array(z.object({ id: identifier, name: z.string().min(1) })),
})
export const deviceFileInboxSchema = z.object({
  files: z.array(deviceFileSchema.extend({ targetMachineId: z.literal(WEB_DEVICE_FILE_TARGET) })),
})
export const deviceFileSentSchema = z.object({ files: z.array(deviceFileSchema) })
const sentDeviceFileSchema = z.object({ file: deviceFileSchema })

export type DeviceFileEntry = z.infer<typeof deviceFileSchema>
export type DeviceFileSource =
  | { kind: "file"; name: string; size: number; file: File }
  | ({ kind: "folder" } & DeviceFileFolder)

export function selectDeviceFileSource(files: readonly File[], folder: boolean): DeviceFileSource {
  if (folder) return { kind: "folder", ...readDeviceFileFolder(files, DEVICE_FILE_MAX_BYTES) }
  const file = files[0]
  if (!file || !isDeviceFileName(file.name)) throw new DeviceFileError("files.error.name")
  if (file.size > DEVICE_FILE_MAX_BYTES) throw new DeviceFileError("files.error.size")
  return { kind: "file", name: file.name, size: file.size, file }
}

async function sha256(bytes: ArrayBuffer): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new DeviceFileError("files.error.https")
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

export async function prepareDeviceFile(source: DeviceFileSource, assertActive: () => void) {
  const bytes = source.kind === "folder"
    ? await packDeviceFileFolder(source, assertActive)
    : await source.file.arrayBuffer()
  assertActive()
  if (bytes.byteLength !== source.size) throw new DeviceFileError("files.error.changed")
  const hash = await sha256(bytes)
  assertActive()
  return { bytes, hash }
}

type TransferOptions = Pick<ApiRequestOptions, "assertActive" | "authenticationAccount" | "onUnauthorized"> & { signal: AbortSignal; onProgress?: (bytes: number) => void }

async function rejectUnauthorized(account: string, options: TransferOptions): Promise<never> {
  if (hasAccountDeletionAuthTransition(account)) throw new UnauthorizedError()
  if (options.onUnauthorized && !await options.onUnauthorized()) {
    throw new DOMException("Retired authentication transition", "AbortError")
  }
  redirectToSignIn(account)
  throw new UnauthorizedError()
}

/** Uses XMLHttpRequest because fetch cannot report how much of a body has been sent. */
export async function uploadDeviceFile(
  upload: { target: string; name: string; hash: string; bytes: ArrayBuffer },
  options: TransferOptions,
) {
  const account = options.authenticationAccount
  if (!account) throw new DOMException("Missing file transfer owner", "AbortError")
  options.signal.throwIfAborted()
  options.assertActive?.()
  const query = new URLSearchParams({ target: upload.target, name: upload.name, sha256: upload.hash })
  const request = new XMLHttpRequest()
  const abort = () => request.abort()
  options.signal.addEventListener("abort", abort, { once: true })
  try {
    await new Promise<void>((resolve, reject) => {
      request.open("POST", `${DEVICE_FILES_API}/send?${query}`)
      request.timeout = TRANSFER_TIMEOUT_MS
      request.setRequestHeader("Content-Type", DEVICE_FILE_CONTENT_TYPE)
      request.setRequestHeader(COMMUNITY_CONTRACT_HEADER, String(COMMUNITY_CONTRACT_VERSION))
      request.setRequestHeader(SESSION_ACCOUNT_HEADER, account)
      request.upload.onprogress = (event) => options.onProgress?.(event.loaded)
      request.onload = () => resolve()
      request.onabort = () => reject(new DOMException("Upload stopped", "AbortError"))
      request.onerror = request.ontimeout = () => reject(new TypeError("Upload failed"))
      request.send(upload.bytes)
    })
  } finally {
    options.signal.removeEventListener("abort", abort)
  }
  options.assertActive?.()
  if (request.status === 409 && request.getResponseHeader(SESSION_ACCOUNT_MISMATCH_HEADER) === "1") {
    throw new DOMException("Request account no longer matches session", "AbortError")
  }
  if (request.status === 401) await rejectUnauthorized(account, options)
  if (request.status < 200 || request.status > 299) throw new ApiError("Upload failed", request.status)
  return sentDeviceFileSchema.parse(JSON.parse(request.responseText)).file
}

export async function downloadDeviceFile(file: DeviceFileEntry, options: TransferOptions): Promise<Blob> {
  const account = options.authenticationAccount
  if (!account) throw new DOMException("Missing file transfer owner", "AbortError")
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(TRANSFER_TIMEOUT_MS)])
  const assertActive = () => {
    signal.throwIfAborted()
    options.assertActive?.()
  }
  const invalid = () => new DeviceFileError("files.error.verify")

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
    if (response.status === 401) await rejectUnauthorized(account, options)
    if (response.status === 404) throw new DeviceFileError("files.error.gone")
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
        options.onProgress?.(offset)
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
