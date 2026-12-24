"use client"

import { useEffect, useRef, useState } from "react"
import { PhonePreviewResponseSchema } from "@alook/shared"
import { useCommunityMutationOrigin } from "./community-origin"

const FRAME_INTERVAL_MS = 1_000
const FRAME_TIMEOUT_MS = 12_000

type PhonePreview =
  | { kind: "idle" | "loading" | "paused" | "unavailable" | "error" }
  | { kind: "frame"; jpeg: string }

function readFrame(result: unknown): string | null {
  const parsed = PhonePreviewResponseSchema.safeParse(result)
  if (!parsed.success || parsed.data.available !== (parsed.data.jpeg !== undefined)) {
    throw new Error("Invalid phone preview frame")
  }
  return parsed.data.jpeg ?? null
}

export function usePhonePreview(machineId: string, ownerUserId: string) {
  const origin = useCommunityMutationOrigin()
  const [preview, setPreview] = useState<PhonePreview>({ kind: "idle" })
  const dispose = useRef<(() => void) | null>(null)
  const open = preview.kind === "loading" || preview.kind === "paused" || preview.kind === "frame"

  useEffect(() => {
    if (!open) return

    let closed = false
    let token: ReturnType<typeof origin.begin>["token"] | undefined
    let nextFrameAt = 0
    let nextFrameTimer: number | undefined
    let requestTimeout: number | undefined
    let inFlight: AbortController | null = null

    const cancelWork = () => {
      window.clearTimeout(nextFrameTimer)
      nextFrameTimer = undefined
      window.clearTimeout(requestTimeout)
      inFlight?.abort()
    }

    const close = () => {
      closed = true
      cancelWork()
      document.removeEventListener("visibilitychange", onVisibilityChange)
    }

    const finish = (kind: "unavailable" | "error") => {
      close()
      setPreview({ kind })
    }

    const schedule = () => {
      if (closed || inFlight || nextFrameTimer !== undefined || document.visibilityState !== "visible") return
      const waitMs = nextFrameAt - Date.now()
      if (waitMs <= 0) {
        void poll()
        return
      }
      nextFrameTimer = window.setTimeout(() => {
        nextFrameTimer = undefined
        void poll()
      }, waitMs)
    }

    const poll = async () => {
      if (closed || document.visibilityState !== "visible") return
      const request = new AbortController()
      inFlight = request
      const canShowFrame = () => !closed && !request.signal.aborted && document.visibilityState === "visible"
      requestTimeout = window.setTimeout(() => {
        if (canShowFrame()) finish("error")
      }, FRAME_TIMEOUT_MS)
      try {
        token ??= origin.begin().token
        if (token.registry?.accountId !== ownerUserId) throw new DOMException("Retired phone preview owner", "AbortError")
        const result = await origin.request<unknown>(token, `/api/community/machines/${encodeURIComponent(machineId)}/phone-preview`, {
          method: "POST",
          body: JSON.stringify({ ownerUserId, action: "frame" }),
          signal: request.signal,
        })
        if (!canShowFrame()) return
        const jpeg = readFrame(result)
        if (jpeg === null) finish("unavailable")
        else setPreview({ kind: "frame", jpeg })
      } catch {
        if (canShowFrame()) finish("error")
      } finally {
        window.clearTimeout(requestTimeout)
        inFlight = null
        nextFrameAt = Date.now() + FRAME_INTERVAL_MS
        schedule()
      }
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        setPreview((current) => current.kind === "paused" ? { kind: "loading" } : current)
        schedule()
      } else {
        cancelWork()
        setPreview({ kind: "paused" })
      }
    }

    dispose.current = close
    document.addEventListener("visibilitychange", onVisibilityChange)
    onVisibilityChange()
    return () => {
      close()
      dispose.current = null
    }
  }, [machineId, open, origin, ownerUserId])

  return {
    preview,
    open,
    toggle: () => {
      dispose.current?.()
      setPreview({ kind: open ? "idle" : "loading" })
    },
    onFrameError: () => {
      dispose.current?.()
      setPreview({ kind: "error" })
    },
  }
}
