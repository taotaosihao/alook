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

function draw(element: HTMLVideoElement, side: number) {
  const scale = Math.min(1, side / Math.max(element.videoWidth, element.videoHeight))
  const canvas = document.createElement("canvas")
  canvas.width = Math.round(element.videoWidth * scale)
  canvas.height = Math.round(element.videoHeight * scale)
  canvas.getContext("2d")?.drawImage(element, 0, 0, canvas.width, canvas.height)
  return canvas
}

/** Shows the camera or a shared screen, and takes a still of it for each thing said. */
export function useCallCamera(startWithCamera: boolean) {
  const video = useRef<HTMLVideoElement | null>(null)
  const stream = useRef<MediaStream | null>(null)
  const frames = useRef<string[]>([])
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
    const frame = draw(element, FRAME_SIDE).toDataURL("image/jpeg", 0.6).split(",")[1]
    if (frame) frames.current = [...frames.current, frame].slice(-CALL_QUICK_MAX_PICTURES)
  }, [])

  useEffect(() => {
    if (!source) return
    const timer = setInterval(grabFrame, FRAME_INTERVAL_MS)
    return () => {
      clearInterval(timer)
      frames.current = []
    }
  }, [grabFrame, source])

  /** The last seconds of the picture, oldest first, ending with this moment. */
  const recentFrames = useCallback(() => {
    grabFrame()
    return frames.current
  }, [grabFrame])

  const flip = useCallback(() => start("camera", facing === "user" ? "environment" : "user"), [facing, start])

  return { source, facing, failed, attach, capture, recentFrames, start, stop, flip }
}
