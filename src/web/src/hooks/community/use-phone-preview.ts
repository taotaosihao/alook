"use client"

import { useEffect, useRef, useState } from "react"
import {
  PhonePreviewResponseSchema, type PhonePreviewAction, type PhonePreviewNotice, type PhonePreviewResponse, type PhoneScreenStep,
} from "@alook/shared"
import { useLatestRef } from "../use-latest-ref"
import { useCommunityMutationOrigin } from "./community-origin"

const FRAME_INTERVAL_MS = 1_000
const FRAME_TIMEOUT_MS = 12_000
/** The phone first ends the step under way, then moves the app. */
const HANDOFF_TIMEOUT_MS = 20_000

type PhonePreview =
  | { kind: "idle" | "loading" | "paused" | "unavailable" | "error" }
  | { kind: "frame"; jpeg: string }
  | { kind: "notice"; notice: PhonePreviewNotice }

export type PhoneHandoff = NonNullable<PhonePreviewResponse["handoff"]>

function readReply(result: unknown): PhonePreviewResponse {
  const parsed = PhonePreviewResponseSchema.safeParse(result)
  if (!parsed.success) throw new Error("Invalid phone preview reply")
  return parsed.data
}

function readFrame(result: unknown): PhonePreviewResponse {
  const reply = readReply(result)
  if (reply.available !== (reply.jpeg !== undefined)) throw new Error("Invalid phone preview frame")
  return reply
}

export function usePhonePreview(machineId: string, ownerUserId: string) {
  const origin = useCommunityMutationOrigin()
  const [preview, setPreview] = useState<PhonePreview>({ kind: "idle" })
  const [steps, setSteps] = useState<PhoneScreenStep[]>([])
  const [handoff, setHandoff] = useState<PhoneHandoff | null>(null)
  const [handing, setHanding] = useState<"no" | "sending" | "locked" | "failed">("no")
  const dispose = useRef<(() => void) | null>(null)
  const open = preview.kind !== "idle" && preview.kind !== "unavailable" && preview.kind !== "error"

  const ask = (token: ReturnType<typeof origin.begin>["token"], action: PhonePreviewAction, signal: AbortSignal) => {
    if (token.registry?.accountId !== ownerUserId) throw new DOMException("Retired phone preview owner", "AbortError")
    return origin.request<unknown>(token, `/api/community/machines/${encodeURIComponent(machineId)}/phone-preview`, {
      method: "POST",
      body: JSON.stringify({ ownerUserId, action }),
      signal,
    })
  }
  const askRef = useLatestRef(ask)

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
        const result = await askRef.current(token, "frame", request.signal)
        if (!canShowFrame()) return
        const reply = readFrame(result)
        setSteps(reply.steps ?? [])
        setHandoff(reply.handoff ?? null)
        if (reply.jpeg !== undefined) setPreview({ kind: "frame", jpeg: reply.jpeg })
        else if (reply.notice) setPreview({ kind: "notice", notice: reply.notice })
        else finish("unavailable")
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
  }, [askRef, open, origin])

  const hand = async (action: PhoneHandoff) => {
    setHanding("sending")
    try {
      const reply = readReply(await ask(origin.begin().token, action, AbortSignal.timeout(HANDOFF_TIMEOUT_MS)))
      setHandoff(reply.handoff ?? null)
      setHanding(reply.notice === "locked" ? "locked" : reply.handoff === action ? "failed" : "no")
    } catch {
      setHanding("failed")
    }
  }

  return {
    preview,
    open,
    steps,
    handoff,
    handing,
    hand,
    toggle: () => {
      dispose.current?.()
      setSteps([])
      setHandoff(null)
      setHanding("no")
      setPreview({ kind: open ? "idle" : "loading" })
    },
    onFrameError: () => {
      dispose.current?.()
      setPreview({ kind: "error" })
    },
  }
}
