"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { CALL_QUICK_MAX_PICTURES } from "@alook/shared/call-quick"
import type { SendAttachment } from "@/lib/community/models/message"

type CallPictureSource = "camera" | "screen"
type Facing = "user" | "environment"

const MAX_PICTURE_SIDE = 1_280
/** Small stills for the instant answer: enough to see what is going on and what moves. */
const FRAME_SIDE = 512
const FRAME_INTERVAL_MS = 1_000
const SKETCH_SIDE = 32
/** How much one spot has to change, out of 255, before it counts as another view. */
const NEW_VIEW_DIFFERENCE = 12

function draw(element: HTMLVideoElement, side: number) {
  const scale = Math.min(1, side / Math.max(element.videoWidth, element.videoHeight))
  const canvas = document.createElement("canvas")
  canvas.width = Math.round(element.videoWidth * scale)
  canvas.height = Math.round(element.videoHeight * scale)
  canvas.getContext("2d")?.drawImage(element, 0, 0, canvas.width, canvas.height)
  return canvas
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
  const frames = useRef<string[]>([])
  const lastSketch = useRef<Uint8ClampedArray | null>(null)
  const request = useRef(0)
  const [source, setSource] = useState<CallPictureSource | null>(null)
  const [facing, setFacing] = useState<Facing>("user")
  const [failed, setFailed] = useState<CallPictureSource | null>(null)

  const stop = useCallback(() => {
    request.current += 1
    for (const track of stream.current?.getTracks() ?? []) track.stop()
    stream.current = null
    if (video.current) video.current.srcObject = null
    setSource(null)
  }, [])

  const start = useCallback(async (next: CallPictureSource, nextFacing: Facing = "user") => {
    const current = ++request.current
    setFailed(null)
    try {
      // Phones cannot open the second camera while the first one is in use.
      if (next === "camera") for (const track of stream.current?.getTracks() ?? []) track.stop()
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
      for (const track of stream.current?.getTracks() ?? []) track.stop()
      stream.current = opened
      opened.getVideoTracks()[0]?.addEventListener("ended", () => { if (stream.current === opened) stop() })
      if (video.current) video.current.srcObject = opened
      setFacing(nextFacing)
      setSource(next)
    } catch (error) {
      if (request.current !== current) return
      // Closing the screen picker is a choice, not a failure.
      const cancelled = next === "screen" && error instanceof DOMException && error.name === "NotAllowedError"
      if (!cancelled) setFailed(next)
      if (next === "camera") stop()
    }
  }, [stop])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- opens the camera once for a video call
    if (startWithCamera) void start("camera")
    return stop
  }, [start, startWithCamera, stop])

  const attach = useCallback((element: HTMLVideoElement | null) => {
    video.current = element
    if (element && stream.current) element.srcObject = stream.current
  }, [])

  const capture = useCallback(async (): Promise<SendAttachment | null> => {
    const element = video.current
    if (!stream.current || !element?.videoWidth) return null
    const canvas = draw(element, MAX_PICTURE_SIDE)
    const { width, height } = canvas
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.8))
    return blob && { file: new File([blob], "call.jpg", { type: "image/jpeg" }), width, height }
  }, [])

  const grabFrame = useCallback(() => {
    const element = video.current
    if (!stream.current || !element?.videoWidth) return
    const canvas = draw(element, FRAME_SIDE)
    const next = sketch(canvas)
    if (next && lastSketch.current && looksTheSame(lastSketch.current, next)) return
    lastSketch.current = next
    const frame = canvas.toDataURL("image/jpeg", 0.6).split(",")[1]
    if (frame) frames.current = [...frames.current, frame].slice(-CALL_QUICK_MAX_PICTURES)
  }, [])

  useEffect(() => {
    if (!source) return
    const timer = setInterval(grabFrame, FRAME_INTERVAL_MS)
    return () => {
      clearInterval(timer)
      frames.current = []
      lastSketch.current = null
    }
  }, [grabFrame, source])

  /** The last seconds of the picture, oldest first, ending with this moment. */
  const recentFrames = useCallback(() => {
    grabFrame()
    return frames.current
  }, [grabFrame])

  const view = useCallback(() => frames.current.at(-1) ?? null, [])

  const flip = useCallback(() => start("camera", facing === "user" ? "environment" : "user"), [facing, start])

  return { source, facing, failed, attach, capture, recentFrames, view, start, stop, flip }
}
