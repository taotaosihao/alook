"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { CALL_QUICK_MAX_PICTURES, CallPictureSchema } from "@alook/shared/call-quick"
import type { SendAttachment } from "@/lib/community/models/message"
import { renderCommunityThumbnail, requiresCommunityThumbnail } from "@/lib/community-image-thumbnail"

type CallPictureSource = "camera" | "screen"
type Facing = "user" | "environment"
/** Gets each new view, and now and then a `sharp` one of what it has seen last. */
type ViewListener = (picture: string | null, sharp?: boolean) => void

const MAX_PICTURE_SIDE = 1_280
const PICTURE_TIMEOUT_MS = 5_000
/** Small stills, whole and in their own shape: enough to see what is going on and what moves. */
const FRAME_SIDE = 640
const FRAME_INTERVAL_MS = 1_000
/** A view that keeps moving, as from a hand, is still sent this often in a size in which writing can be read. */
const SHARP_EVERY = 3
const SKETCH_SIDE = 32
/** How much one spot has to change, out of 255, before it counts as another view. */
const NEW_VIEW_DIFFERENCE = 12

function draw(source: HTMLVideoElement | HTMLCanvasElement, width: number, height: number) {
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d")
  if (!context) return null
  context.drawImage(source, 0, 0, width, height)
  return canvas
}

function encodeJpeg(canvas: HTMLCanvasElement, quality: number, signal: AbortSignal) {
  return new Promise<Blob | null>((resolve) => {
    signal.throwIfAborted()
    const cancel = () => resolve(null)
    signal.addEventListener("abort", cancel, { once: true })
    canvas.toBlob((blob) => {
      signal.removeEventListener("abort", cancel)
      resolve(blob?.type === "image/jpeg" && blob.size > 0 ? blob : null)
    }, "image/jpeg", quality)
  })
}

function drawFrame(element: HTMLVideoElement, side: number) {
  const scale = Math.min(1, side / Math.max(element.videoWidth, element.videoHeight))
  return draw(element, Math.round(element.videoWidth * scale), Math.round(element.videoHeight * scale))
}

/** Null when not even the coarsest one is small enough to send. */
function toPicture(canvas: HTMLCanvasElement | null, ...qualities: number[]) {
  for (const quality of qualities) {
    const picture = CallPictureSchema.safeParse(canvas?.toDataURL("image/jpeg", quality).split(",")[1])
    if (picture.success) return picture.data
  }
  return null
}

function canSee(stream: MediaStream | null, element: HTMLVideoElement | null): element is HTMLVideoElement {
  const track = stream?.getVideoTracks()[0]
  return track?.readyState === "live" && track.enabled && !track.muted && element?.srcObject === stream
    && element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && element.videoWidth > 0 && element.videoHeight > 0
}

function sketch(canvas: HTMLCanvasElement): Uint8ClampedArray | null {
  const small = document.createElement("canvas")
  small.width = small.height = SKETCH_SIDE
  const context = small.getContext("2d", { willReadFrequently: true })
  context?.drawImage(canvas, 0, 0, SKETCH_SIDE, SKETCH_SIDE)
  return context?.getImageData(0, 0, SKETCH_SIDE, SKETCH_SIDE).data ?? null
}

function looksTheSame(before: Uint8ClampedArray, now: Uint8ClampedArray) {
  return now.every((value, index) => Math.abs(value - before[index]!) <= NEW_VIEW_DIFFERENCE)
}

/** Shows the camera or a shared screen, and takes a still of it for each thing said. */
export function useCallCamera(startWithCamera: boolean) {
  const video = useRef<HTMLVideoElement | null>(null)
  const stream = useRef<MediaStream | null>(null)
  const captures = useRef(new Set<AbortController>())
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined)
  const frames = useRef<string[]>([])
  const notify = useRef<ViewListener | null>(null)
  const lastSketch = useRef<Uint8ClampedArray | null>(null)
  /** How many small stills were sent since the last sharp one. */
  const sinceSharp = useRef(0)
  const request = useRef(0)
  const [waitingForCamera, setWaitingForCamera] = useState(() => startWithCamera && typeof window !== "undefined" && "alookCallSpeech" in window)
  const [source, setSource] = useState<CallPictureSource | null>(null)
  const [facing, setFacing] = useState<Facing>("user")
  const [failed, setFailed] = useState<CallPictureSource | null>(null)

  const subscribeView = useCallback((listener: ViewListener) => {
    notify.current = listener
    return () => { notify.current = null }
  }, [])

  const clearView = useCallback(() => {
    for (const capture of captures.current) capture.abort()
    frames.current = []
    lastSketch.current = null
    sinceSharp.current = 0
    notify.current?.(null)
  }, [])

  const currentVideo = useCallback(() => {
    const element = video.current
    return canSee(stream.current, element) ? element : null
  }, [])

  const grabFrame = useCallback(() => {
    const element = currentVideo()
    if (!element) {
      if (frames.current.length) clearView()
      return
    }
    const canvas = drawFrame(element, FRAME_SIDE)
    if (!canvas) return clearView()
    const next = sketch(canvas)
    const still = Boolean(next && lastSketch.current && looksTheSame(lastSketch.current, next))
    if (!still) {
      const frame = toPicture(canvas, 0.6)
      if (!frame) return clearView()
      lastSketch.current = next
      sinceSharp.current += 1
      frames.current = [...frames.current, frame].slice(-CALL_QUICK_MAX_PICTURES)
      notify.current?.(frame)
    }
    if (sinceSharp.current < (still ? 1 : SHARP_EVERY)) return
    sinceSharp.current = 0
    const sharp = toPicture(drawFrame(element, MAX_PICTURE_SIDE), 0.75, 0.5)
    if (sharp) notify.current?.(sharp, true)
  }, [clearView, currentVideo])

  const scheduleFrames = useCallback(() => {
    clearInterval(timer.current)
    timer.current = setInterval(grabFrame, FRAME_INTERVAL_MS)
  }, [grabFrame])

  const firstFrame = useCallback(() => {
    if (frames.current.length || !currentVideo()) return
    grabFrame()
    scheduleFrames()
  }, [currentVideo, grabFrame, scheduleFrames])

  const release = useCallback(() => {
    const previous = stream.current
    stream.current = null
    clearInterval(timer.current)
    clearView()
    for (const track of previous?.getTracks() ?? []) track.stop()
    if (video.current) video.current.srcObject = null
    setSource(null)
  }, [clearView])

  const stop = useCallback(() => {
    request.current += 1
    release()
    setWaitingForCamera(false)
  }, [release])

  const start = useCallback(async (next: CallPictureSource, nextFacing: Facing = "user") => {
    const current = ++request.current
    setFailed(null)
    try {
      if (next === "camera" && stream.current) {
        // Phones cannot open the second camera while the first one is in use.
        release()
      }
      const opened = next === "screen"
        ? await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
        : await navigator.mediaDevices.getUserMedia({
            video: { facingMode: nextFacing, width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: false,
          })
      if (request.current !== current) {
        for (const track of opened.getTracks()) track.stop()
        return
      }
      const track = opened.getVideoTracks()[0]
      if (!track || track.readyState === "ended") {
        for (const item of opened.getTracks()) item.stop()
        throw new DOMException("No active video track", "NotReadableError")
      }
      if (stream.current) release()
      stream.current = opened
      track.addEventListener("ended", () => { if (stream.current === opened) stop() })
      track.addEventListener("mute", () => { if (stream.current === opened) clearView() })
      if (video.current) video.current.srcObject = opened
      scheduleFrames()
      setFacing(nextFacing)
      setWaitingForCamera(false)
      setSource(next)
    } catch (error) {
      if (request.current !== current) return
      // Closing the screen picker is a choice, not a failure.
      const cancelled = next === "screen" && error instanceof DOMException && error.name === "NotAllowedError"
      if (!cancelled) setFailed(next)
      if (next === "camera" || !stream.current) stop()
    }
  }, [clearView, release, scheduleFrames, stop])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- opens the camera once for a video call
    if (startWithCamera) void start("camera")
    return stop
  }, [start, startWithCamera, stop])

  const attach = useCallback((element: HTMLVideoElement | null) => {
    video.current?.removeEventListener("loadeddata", firstFrame)
    video.current = element
    element?.addEventListener("loadeddata", firstFrame)
    if (element && stream.current) element.srcObject = stream.current
  }, [firstFrame])

  const capture = useCallback(async (): Promise<SendAttachment | null> => {
    const element = currentVideo()
    const current = stream.current
    if (!element) return null
    const controller = new AbortController()
    const { signal } = controller
    const active = () => !signal.aborted && current === stream.current && currentVideo() === element
    captures.current.add(controller)
    const timeout = setTimeout(() => controller.abort(), PICTURE_TIMEOUT_MS)
    try {
      const canvas = drawFrame(element, MAX_PICTURE_SIDE)
      if (!canvas) return null
      const { width, height } = canvas
      const blob = await encodeJpeg(canvas, 0.8, signal)
      if (!blob || !active()) return null
      const file = new File([blob], "call.jpg", { type: "image/jpeg" })
      if (!requiresCommunityThumbnail(file.size, width, height)) return { file, width, height }
      const thumbnailBlob = await renderCommunityThumbnail(width, height, (w, h) => {
        const thumbnail = draw(canvas, w, h)
        return thumbnail && ((quality) => encodeJpeg(thumbnail, quality, signal))
      }, signal)
      return thumbnailBlob && active() ? { file, width, height, thumbnailBlob } : null
    } catch {
      return null
    } finally {
      clearTimeout(timeout)
      captures.current.delete(controller)
    }
  }, [currentVideo])

  /** The last seconds of the picture, oldest first, ending with this moment. */
  const recentFrames = useCallback(() => {
    grabFrame()
    return frames.current
  }, [grabFrame])

  /** The view for somebody who has seen none yet. A sharp one follows. */
  const view = useCallback(() => {
    if (!currentVideo()) return null
    sinceSharp.current = Math.max(1, sinceSharp.current)
    return frames.current.at(-1) ?? null
  }, [currentVideo])

  const flip = useCallback(() => start("camera", facing === "user" ? "environment" : "user"), [facing, start])

  return { source, facing, failed, waitingForCamera, attach, capture, recentFrames, view, subscribeView, start, stop, flip }
}
