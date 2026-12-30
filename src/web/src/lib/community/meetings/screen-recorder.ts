import { keepPart, SCREEN_PART_MS } from "./screen-recordings"

const LOOK_EVERY_MS = 2_000
/** Moving faces must not send a picture every time. */
const LEAST_BETWEEN_MS = 10_000
const SKETCH_SIDE = 32
const SPOT_DIFFERENCE = 24
/** How many of the spots have to change before it counts as another slide or window. */
const NEW_VIEW_SPOTS = SKETCH_SIDE * SKETCH_SIDE / 12
const TYPES = ["video/webm;codecs=vp9,opus", "video/webm", "video/mp4"]

export function looksNew(before: Uint8ClampedArray | null, now: Uint8ClampedArray): boolean {
  if (!before) return true
  let changed = 0
  for (let spot = 0; spot < now.length; spot += 4) {
    if ([0, 1, 2].some((color) => Math.abs(now[spot + color]! - before[spot + color]!) > SPOT_DIFFERENCE)) changed += 1
  }
  return changed > NEW_VIEW_SPOTS
}

/** Keeps the shared picture with the sound on this device, and passes on a still each time the view changes. */
export function recordScreen({ owner, meetingId, picture, sound, nowMs, onStill, onEnd }: {
  owner: string
  meetingId: string
  picture: MediaStream
  sound: MediaStream
  /** Where the meeting is now, or null as long as that is not known. */
  nowMs: () => number | null
  /** False when it did not arrive. */
  onStill: (still: Blob, atMs: number) => Promise<boolean>
  onEnd: () => void
}): { stop: () => void } {
  const stream = new MediaStream([...picture.getVideoTracks(), ...sound.getAudioTracks()])
  const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported(type))
  const video = document.createElement("video")
  video.muted = true
  video.playsInline = true
  video.srcObject = picture
  void video.play().catch(() => undefined)
  let recorder: MediaRecorder | null = null
  let part: ReturnType<typeof setTimeout> | undefined
  let seen: Uint8ClampedArray | null = null
  let sentAt = -Infinity
  let stopped = false

  function nextPart() {
    clearTimeout(part)
    const startMs = nowMs()
    if (stopped) return
    if (startMs === null) { part = setTimeout(nextPart, 500); return }
    const current = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: 600_000, audioBitsPerSecond: 32_000 })
    keepPart({ owner, meetingId, startMs }, new Promise((resolve) => {
      current.ondataavailable = ({ data }) => { resolve(data) }
      current.onstop = () => { resolve(new Blob()) }
    })).catch(end)
    current.onerror = end
    current.start()
    recorder = current
    part = setTimeout(() => { current.stop(); nextPart() }, SCREEN_PART_MS)
  }

  async function look() {
    const atMs = nowMs()
    if (atMs === null || Date.now() - sentAt < LEAST_BETWEEN_MS || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth) return
    const small = draw(video, SKETCH_SIDE, SKETCH_SIDE)
    const now = small?.getImageData(0, 0, SKETCH_SIDE, SKETCH_SIDE).data
    if (!now || !looksNew(seen, now)) return
    const still = await new Promise<Blob | null>((resolve) => { draw(video, video.videoWidth, video.videoHeight)!.canvas.toBlob(resolve, "image/jpeg", 0.75) })
    if (!still || stopped) return
    const before = seen
    seen = now
    sentAt = Date.now()
    // What did not arrive is still news the next time.
    if (!await onStill(still, atMs)) seen = before
  }

  function end() {
    if (stopped) return
    stop()
    onEnd()
  }
  function stop() {
    stopped = true
    clearTimeout(part)
    clearInterval(looking)
    if (recorder?.state === "recording") recorder.stop()
    for (const track of picture.getTracks()) track.stop()
    video.srcObject = null
  }

  const looking = setInterval(() => { void look() }, LOOK_EVERY_MS)
  picture.getVideoTracks()[0]?.addEventListener("ended", end)
  nextPart()
  return { stop }
}

function draw(video: HTMLVideoElement, width: number, height: number) {
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d")
  context?.drawImage(video, 0, 0, width, height)
  return context
}
