import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { CallClientMessage, CallServerMessage } from "@alook/shared/call-live"
import * as callAudio from "@/lib/community/calls/call-audio"
import { buildAttachmentUploadFormData } from "@/lib/community/media/attachment-upload"
import type { SendAttachment } from "@/lib/community/models/message"
import type { DM } from "@/lib/community/models/people"
import { CommunityDbProvider } from "@/lib/community-db/projections"
import { createCommunityQueryOwner } from "@/test/community-query-owner"
import { act, fireEvent, render, screen, waitFor, within } from "@/test/react-dom-harness"
import { useState, type ComponentProps } from "react"
import { BotCallDialog } from "./bot-call-dialog"

const openChat = vi.fn()

function Call(props: Omit<ComponentProps<typeof BotCallDialog>, "small" | "onSmall" | "onOpenChat">) {
  const [small, setSmall] = useState(false)
  return <BotCallDialog {...props} small={small} onSmall={setSmall} onOpenChat={openChat} />
}

const dm: DM = { id: "dm", userId: "bot", name: "Coder", discriminator: "0042", avatar: "C", avatarVersion: 0, status: "online", preview: "", peerKind: "bot" }
const fetchQuick = vi.fn<typeof fetch>()
const recognizers: FakeRecognition[] = []
const spoken: string[] = []

class FakeRecognition {
  lang = ""
  continuous = false
  interimResults = false
  running = false
  onstart: (() => void) | null = null
  onresult: ((event: unknown) => void) | null = null
  onerror: ((event: { error: string }) => void) | null = null
  onend: (() => void) | null = null
  constructor() { recognizers.push(this) }
  start() { this.running = true; this.onstart?.() }
  abort() { this.running = false; this.onend?.() }
  hear(text: string) { this.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: text } }] }) }
}

beforeEach(() => {
  recognizers.length = spoken.length = 0
  fetchQuick.mockReset().mockImplementation(() => Promise.resolve(Response.json({}, { status: 501 })))
  vi.stubGlobal("fetch", (...request: Parameters<typeof fetch>) => String(request[0]).endsWith("/calls/session")
    ? Promise.resolve(Response.json({}, { status: 501 }))
    : fetchQuick(...request))
  vi.stubGlobal("SpeechRecognition", FakeRecognition)
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal("SpeechSynthesisUtterance", class { onend?: () => void; lang = ""; constructor(readonly text: string) {} })
  vi.stubGlobal("speechSynthesis", { cancel: vi.fn(), speak: (utterance: { text: string; onend?: () => void }) => { spoken.push(utterance.text); utterance.onend?.() } })
})
afterEach(() => { vi.unstubAllGlobals() })

const old = { id: "old", authorId: "bot", content: "Earlier reply", seq: 4 }

it("sends what was said as a message and reads only replies from this call", async () => {
  const send = vi.fn().mockResolvedValue({ id: "sent", seq: 5 })
  const props = { dm, mode: "voice" as const, startSeq: 4, onSend: send, onEnd: vi.fn() }
  const view = render(<Call {...props} messages={[old]} />)
  expect(await screen.findByText("Listening")).toBeVisible()
  act(() => recognizers.at(-1)!.hear("Run the tests"))
  await waitFor(() => expect(send).toHaveBeenCalledOnce(), { timeout: 3_000 })
  expect(send.mock.calls[0]).toEqual(["bot", expect.stringMatching(/^🎙️ Run the tests\n\n\(Voice call:/), undefined])
  expect(await screen.findByText("Sent to Coder")).toBeVisible()

  view.rerender(<Call {...props} messages={[old, { id: "new", authorId: "bot", content: "**All** passed", seq: 6 }]} />)
  await waitFor(() => expect(spoken).toEqual(["All passed"]))
  expect(await screen.findByText("Listening")).toBeVisible()

  act(() => recognizers.at(-1)!.hear("Thanks"))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2), { timeout: 3_000 })
  expect(send.mock.calls[1]).toEqual(["bot", "🎙️ Thanks", undefined])

  fireEvent.click(screen.getByRole("button", { name: "End call" }))
  expect(props.onEnd).toHaveBeenCalledOnce()
  view.unmount()
  expect(recognizers.every((recognizer) => !recognizer.running)).toBe(true)
})

it("offers typing when the browser has no speech recognition", async () => {
  vi.stubGlobal("SpeechRecognition", undefined)
  const send = vi.fn().mockResolvedValue({ id: "sent", seq: 5 })
  render(<Call dm={dm} mode="voice" startSeq={0} messages={[]} onSend={send} onEnd={vi.fn()} />)
  expect(await screen.findByRole("alert")).toHaveTextContent("Speech recognition isn’t available here.")
  fireEvent.change(screen.getByRole("textbox", { name: "Type a message" }), { target: { value: "Hello" } })
  fireEvent.click(screen.getByRole("button", { name: "Send" }))
  await waitFor(() => expect(send).toHaveBeenCalledWith("bot", expect.stringContaining("🎙️ Hello"), undefined))
})

it("opens the camera for a video call and closes it at the end", async () => {
  const stopTrack = vi.fn()
  const track = { stop: stopTrack, addEventListener: vi.fn() }
  const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [track], getVideoTracks: () => [track] })
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } })
  Object.defineProperty(HTMLMediaElement.prototype, "srcObject", { configurable: true, writable: true, value: null })
  const view = render(<Call dm={dm} mode="video" startSeq={0} messages={[]} onSend={vi.fn()} onEnd={vi.fn()} />)
  expect(await screen.findByRole("button", { name: "Turn off camera" })).toBeVisible()
  expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false }))
  expect(screen.getByText("What this view shows is sent when you speak.")).toBeVisible()
  view.unmount()
  expect(stopTrack).toHaveBeenCalled()
  Reflect.deleteProperty(navigator, "mediaDevices")
  Reflect.deleteProperty(HTMLMediaElement.prototype, "srcObject")
})

it("answers at once and hands the bot what was already said", async () => {
  fetchQuick.mockImplementation(() => Promise.resolve(new Response("Looks fine. Let me check.")))
  const send = vi.fn().mockResolvedValue({ id: "sent", seq: 5 })
  render(<Call dm={dm} mode="voice" startSeq={4} messages={[old]} onSend={send} onEnd={vi.fn()} />)
  await screen.findByText("Listening")
  act(() => recognizers.at(-1)!.hear("Is the build ok?"))
  await waitFor(() => expect(spoken.join(" ")).toBe("Looks fine. Let me check."), { timeout: 3_000 })
  expect(screen.getAllByRole("listitem").map((line) => line.textContent)).toEqual(["YouIs the build ok?", "CoderLooks fine. Let me check."])
  expect(JSON.parse(String(fetchQuick.mock.calls[0]![1]!.body))).toEqual({
    botUserId: "bot", text: "Is the build ok?", pictures: [], history: [{ role: "assistant", text: "Earlier reply" }],
  })
  await waitFor(() => expect(send).toHaveBeenCalledOnce())
  expect(send.mock.calls[0]![1]).toMatch(/^🎙️ Is the build ok\?\n\n> ⚡ Looks fine\. Let me check\.\n\n\(⚡ is your quick thinking/)
})

it("stops asking for quick answers when the server has none", async () => {
  vi.stubGlobal("SpeechRecognition", undefined)
  const send = vi.fn().mockResolvedValue({ id: "sent", seq: 5 })
  render(<Call dm={dm} mode="voice" startSeq={0} messages={[]} onSend={send} onEnd={vi.fn()} />)
  for (const text of ["One", "Two"]) {
    fireEvent.change(await screen.findByRole("textbox", { name: "Type a message" }), { target: { value: text } })
    fireEvent.click(screen.getByRole("button", { name: "Send" }))
    await waitFor(() => expect(send).toHaveBeenLastCalledWith("bot", expect.stringContaining(`🎙️ ${text}`), undefined))
  }
  expect(fetchQuick).toHaveBeenCalledOnce()
})

it("can close while the session and camera are starting and stops a late camera grant", async () => {
  let signal: AbortSignal | null | undefined
  vi.stubGlobal("fetch", (_: string, init: RequestInit) => {
    signal = init.signal
    return new Promise(() => {})
  })
  const camera = Promise.withResolvers<MediaStream>()
  const stop = vi.fn()
  const onEnd = vi.fn()
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: () => camera.promise } })
  try {
    const view = render(<Call dm={dm} mode="video" startSeq={0} messages={[]} onSend={vi.fn()} onEnd={onEnd} />)
    expect(screen.getByRole("button", { name: "End call" })).toHaveTextContent("End call")
    fireEvent.click(screen.getByRole("button", { name: "End call" }))
    expect(onEnd).toHaveBeenCalledOnce()
    view.unmount()
    expect(signal?.aborted).toBe(true)
    camera.resolve({ getTracks: () => [{ stop }] } as unknown as MediaStream)
    await waitFor(() => expect(stop).toHaveBeenCalledOnce())
    expect(recognizers).toHaveLength(0)
  } finally {
    Reflect.deleteProperty(navigator, "mediaDevices")
  }
})

it("can retry a recognizer that failed during construction", async () => {
  let first = true
  vi.stubGlobal("SpeechRecognition", class extends FakeRecognition {
    constructor() {
      if (first) {
        first = false
        throw new DOMException("Speech disabled", "NotAllowedError")
      }
      super()
    }
  })
  render(<Call dm={dm} mode="voice" startSeq={0} messages={[]} onSend={vi.fn()} onEnd={vi.fn()} />)
  expect(await screen.findByRole("alert")).toHaveTextContent(/microphone access/i)
  fireEvent.click(screen.getByRole("button", { name: "Try microphone again" }))
  expect(await screen.findByText("Listening")).toBeVisible()
})

it("points Mac users to Dictation when recognition ends immediately, then retries with a fresh recognizer", async () => {
  vi.stubGlobal("__ALOOK_NATIVE_RUNTIME__", { platform: "macos" })
  render(<Call dm={dm} mode="voice" startSeq={0} messages={[]} onSend={vi.fn()} onEnd={vi.fn()} />)
  await screen.findByText("Listening")
  const first = recognizers.at(-1)!
  act(() => { for (let i = 0; i < 5; i++) first.onend?.() })
  expect(screen.getByRole("alert")).toHaveTextContent("Dictation")
  fireEvent.click(screen.getByRole("button", { name: "Try microphone again" }))
  const next = recognizers.at(-1)!
  expect(next).not.toBe(first)
  act(() => next.onend?.())
  expect(screen.getByText("Listening")).toBeVisible()
})

it("keeps the phone's microphone permission request separate from the camera request", async () => {
  const bridge = { postMessage: vi.fn(), onmessage: null }
  vi.stubGlobal("alookCallSpeech", bridge)
  const camera = Promise.withResolvers<MediaStream>()
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: () => camera.promise } })
  try {
    const view = render(<Call dm={dm} mode="video" startSeq={0} messages={[]} onSend={vi.fn()} onEnd={vi.fn()} />)
    expect(await screen.findByText("Starting the camera…")).toBeVisible()
    expect(bridge.postMessage).not.toHaveBeenCalled()
    camera.reject(new DOMException("Denied", "NotAllowedError"))
    await waitFor(() => expect(bridge.postMessage).toHaveBeenCalledWith(JSON.stringify({ type: "listen", lang: "en-US" })))
    view.unmount()
    expect(bridge.postMessage).toHaveBeenLastCalledWith(JSON.stringify({ type: "end" }))
    expect(bridge.onmessage).toBeNull()
  } finally {
    Reflect.deleteProperty(navigator, "mediaDevices")
  }
})

function videoSource() {
  const track = Object.assign(new EventTarget(), { enabled: true, muted: false, readyState: "live", stop: vi.fn() })
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] }
  return { track, stream }
}

async function liveVideo(width = 720, height = 1280, registry?: ComponentProps<typeof CommunityDbProvider>["registry"]) {
  const camera = videoSource()
  const display = videoSource()
  const picker = Promise.withResolvers<typeof display.stream>()
  const getUserMedia = vi.fn().mockResolvedValue(camera.stream)
  const getDisplayMedia = vi.fn(() => picker.promise)
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia, getDisplayMedia } })
  const sent: CallClientMessage[] = []
  const sockets: TestSocket[] = []
  class TestSocket {
    static OPEN = 1
    readyState = 1
    onmessage?: (event: { data: string }) => void
    constructor() { sockets.push(this) }
    send(data: string) { sent.push(JSON.parse(data) as CallClientMessage) }
    say(message: CallServerMessage) { this.onmessage?.({ data: JSON.stringify(message) }) }
    close() { this.readyState = 3 }
  }
  vi.stubGlobal("WebSocket", TestSocket)
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ id: "call" }, { status: 201 })))
  vi.stubGlobal("matchMedia", undefined)
  const clearAudio = vi.fn()
  vi.spyOn(callAudio, "openCallAudio").mockResolvedValue({
    openMicrophone: vi.fn(), setMuted: vi.fn(), play: vi.fn(), finish: vi.fn(), clear: clearAudio, resume: vi.fn(), close: vi.fn(),
  })
  const draw = vi.fn()
  const pixels = new Uint8ClampedArray(4)
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: draw, fillRect: vi.fn(), getImageData: () => ({ data: pixels.slice() }),
  } as unknown as CanvasRenderingContext2D)
  const encode = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,/9j/AAAA")
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(new Blob(["photo"], { type: "image/jpeg" })))
  const send = vi.fn<(bot: string, text: string, attachments: SendAttachment[] | undefined) => Promise<{ id: string; seq: number } | null>>().mockResolvedValue({ id: "sent", seq: 5 })
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }))
  const tick = () => act(() => { vi.advanceTimersByTime(1_000) })
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] })
  const dialog = render(<Call dm={dm} mode="voice" startSeq={4} messages={[old]} onSend={send} onEnd={vi.fn()} />, registry && { wrapper: ({ children }) => <CommunityDbProvider registry={registry}>{children}</CommunityDbProvider> })
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  const socket = sockets[0]!
  act(() => socket.say({ type: "ready", duplex: true }))
  const video = screen.getByLabelText("Camera preview")
  Object.defineProperties(video, {
    videoWidth: { value: width }, videoHeight: { value: height }, readyState: { value: HTMLMediaElement.HAVE_CURRENT_DATA },
  })
  return { dialog, camera, display, picker, getUserMedia, getDisplayMedia, socket, sent, draw, encode, send, click, tick, video, pixels, clearAudio }
}

function restoreVideo() {
  vi.useRealTimers()
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, "mediaDevices")
}

it.each([
  { source: "camera", width: 1080, height: 1920, size: 123263, photo: [720, 1280], thumbnail: [405, 720] },
  { source: "screen", width: 1920, height: 1080, size: 123263, photo: [1280, 720], thumbnail: [720, 405] },
  { source: "camera", width: 721, height: 405, size: 4096, photo: [721, 405], thumbnail: [720, 404] },
  { source: "camera", width: 720, height: 405, size: 256 * 1024, photo: [720, 405], thumbnail: null },
  { source: "screen", width: 720, height: 405, size: 256 * 1024 + 1, photo: [720, 405], thumbnail: [720, 405] },
])("hands off the $source JPEG and required thumbnail for $width × $height at $size bytes", async ({ source, width, height, size, photo, thumbnail }) => {
  try {
    const { dialog, display, picker, socket, send, click, draw, video } = await liveVideo(width, height)
    if (source === "screen") {
      click("Share screen")
      await act(async () => { picker.resolve(display.stream) })
    } else await act(async () => { click("Turn on camera") })
    const original = new Blob([new Uint8Array(size)], { type: "image/jpeg" })
    const preview = new Blob(["preview"], { type: "image/jpeg" })
    const encode = vi.mocked(HTMLCanvasElement.prototype.toBlob)
      .mockImplementationOnce((done) => done(original))
      .mockImplementationOnce((done) => done(preview))
    await act(async () => {
      socket.say({ type: "asked", text: "Check" })
      socket.say({ type: "answered", text: "Check", quick: "" })
    })
    expect(send).toHaveBeenCalledOnce()
    const attachment = send.mock.calls[0]![2]![0]!
    expect(attachment).toMatchObject({ width: photo[0], height: photo[1], file: { name: "call.jpg", type: "image/jpeg", size } })
    expect(draw).toHaveBeenCalledWith(video, 0, 0, ...photo)
    const form = buildAttachmentUploadFormData(attachment)
    expect(form.get("width")).toBe(String(photo[0]))
    expect(form.get("height")).toBe(String(photo[1]))
    if (thumbnail) {
      expect(attachment.thumbnailBlob).toBe(preview)
      expect(form.get("thumbnail")).toMatchObject({ name: "thumbnail.jpg", type: "image/jpeg", size: preview.size })
      expect(draw).toHaveBeenCalledWith(encode.mock.contexts[0], 0, 0, ...thumbnail)
      expect(encode.mock.contexts[1]).toMatchObject({ width: thumbnail[0], height: thumbnail[1] })
      expect(encode).toHaveBeenNthCalledWith(2, expect.any(Function), "image/jpeg", expect.any(Number))
    } else {
      expect(encode).toHaveBeenCalledOnce()
      expect(form.has("thumbnail")).toBe(false)
    }
    dialog.unmount()
  } finally {
    restoreVideo()
  }
})

it.each(["revoked", "muted", "replaced"])("drops the pending thumbnail when the camera is %s even if encoding completes later", async (action) => {
  try {
    const { dialog, socket, send, click, camera, picker, display } = await liveVideo()
    await act(async () => { click("Turn on camera") })
    let finish!: BlobCallback
    vi.mocked(HTMLCanvasElement.prototype.toBlob)
      .mockImplementationOnce((done) => done(new Blob(["photo"], { type: "image/jpeg" })))
      .mockImplementationOnce((done) => { finish = done })
    await act(async () => {
      socket.say({ type: "asked", text: "Check" })
      socket.say({ type: "answered", text: "Check", quick: "" })
    })
    expect(finish).toBeTypeOf("function")
    expect(send).not.toHaveBeenCalled()
    await act(async () => {
      if (action === "replaced") {
        click("Share screen")
        picker.resolve(display.stream)
      } else if (action === "muted") {
        camera.track.muted = true
        camera.track.dispatchEvent(new Event("mute"))
        camera.track.muted = false
      } else {
        camera.track.readyState = "ended"
        camera.track.dispatchEvent(new Event("ended"))
      }
    })
    expect(send).toHaveBeenCalledWith("bot", expect.stringContaining("Check"), undefined)
    await act(async () => { finish(new Blob(["late"], { type: "image/jpeg" })) })
    expect(send).toHaveBeenCalledOnce()
    dialog.unmount()
  } finally {
    restoreVideo()
  }
})

it.each(["empty", "wrong type", "exception", "timeout"])("sends text once without a partial attachment on thumbnail %s", async (failure) => {
  try {
    const { dialog, socket, send, click } = await liveVideo()
    await act(async () => { click("Turn on camera") })
    vi.mocked(HTMLCanvasElement.prototype.toBlob)
      .mockImplementationOnce((done) => done(new Blob(["photo"], { type: "image/jpeg" })))
      .mockImplementationOnce((done) => {
        if (failure === "exception") throw new DOMException("Encoder failed")
        if (failure === "empty") done(null)
        if (failure === "wrong type") done(new Blob(["png"], { type: "image/png" }))
      })
    await act(async () => { socket.say({ type: "answered", text: "Check", quick: "" }) })
    if (failure === "timeout") {
      expect(send).not.toHaveBeenCalled()
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    }
    expect(send).toHaveBeenCalledExactlyOnceWith("bot", expect.stringContaining("Check"), undefined)
    dialog.unmount()
  } finally {
    restoreVideo()
  }
})

it("shares only granted video, clears the view before switching and stops immediately on withdrawal", async ({ onTestFinished }) => {
  onTestFinished(restoreVideo)
  const { dialog, camera, display, picker, getUserMedia, getDisplayMedia, socket, sent, draw, encode, send, click, tick, video } = await liveVideo()
  tick()
  expect(getUserMedia).not.toHaveBeenCalled()
  expect(getDisplayMedia).not.toHaveBeenCalled()
  expect(sent).toEqual([{ type: "start", language: "en-US", history: [{ role: "assistant", text: "Earlier reply" }], passes: true, states: true, zone: expect.any(String) }])

  await act(async () => { click("Turn on camera") })
  tick()
  // Whole and in its own shape.
  expect(draw).toHaveBeenCalledWith(video, 0, 0, 360, 640)
  expect(encode.mock.contexts[0]).toMatchObject({ width: 360, height: 640 })
  expect(encode).toHaveBeenCalledWith("image/jpeg", 0.6)
  expect(sent.at(-1)).toEqual({ type: "frame", picture: "/9j/AAAA" })
  act(() => socket.say({ type: "asked", text: "Read this" }))
  expect(draw).toHaveBeenCalledWith(video, 0, 0, 720, 1280)
  click("Share screen")
  expect(sent.at(-1)).toEqual({ type: "frame", picture: "/9j/AAAA" })
  expect(camera.track.stop).not.toHaveBeenCalled()
  expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: false })
  tick()
  // The camera stays on until a screen is chosen, and its view rests.
  expect(sent.at(-1)).toEqual({ type: "frame", picture: "/9j/AAAA", sharp: true })
  expect(encode).toHaveBeenCalledTimes(2)

  encode.mockReturnValue("data:image/jpeg;base64,/9j/BBBB")
  await act(async () => { picker.resolve(display.stream) })
  expect(sent.at(-1)).toEqual({ type: "blind" })
  expect(camera.track.stop).toHaveBeenCalledOnce()
  act(() => { camera.track.dispatchEvent(new Event("ended")) })
  tick()
  expect(sent.at(-1)).toEqual({ type: "frame", picture: "/9j/BBBB" })
  await act(async () => { socket.say({ type: "answered", text: "Read this", quick: "" }) })
  expect(send).toHaveBeenCalledWith("bot", expect.stringContaining("Read this"), undefined)

  display.track.muted = true
  act(() => { display.track.dispatchEvent(new Event("mute")) })
  expect(sent.at(-1)).toEqual({ type: "blind" })
  tick()
  expect(encode).toHaveBeenCalledTimes(3)
  display.track.muted = false
  tick()
  expect(sent.at(-1)).toEqual({ type: "frame", picture: "/9j/BBBB" })
  act(() => { display.track.dispatchEvent(new Event("ended")) })
  expect(sent.at(-1)).toEqual({ type: "blind" })
  tick()
  expect(encode).toHaveBeenCalledTimes(4)
  expect(socket.readyState).toBe(WebSocket.OPEN)
  dialog.unmount()
  expect(socket.readyState).toBe(3)
})

it("keeps a full-size photo for the bot, then stays audio-only after camera off and a cancelled screen picker", async ({ onTestFinished }) => {
  onTestFinished(restoreVideo)
  const { dialog, picker, socket, sent, send, click, tick } = await liveVideo()
  await act(async () => { click("Turn on camera") })
  tick()
  await act(async () => {
    socket.say({ type: "asked", text: "Check" })
    socket.say({ type: "answered", text: "Check", quick: "" })
  })
  expect(send).toHaveBeenCalledWith("bot", expect.stringContaining("Check"), [
    expect.objectContaining({ width: 720, height: 1280, file: expect.objectContaining({ type: "image/jpeg" }) }),
  ])
  click("Turn off camera")
  expect(sent.at(-1)).toEqual({ type: "blind" })
  click("Share screen")
  await act(async () => { picker.reject(new DOMException("Cancelled", "NotAllowedError")) })
  tick()
  expect(sent.slice(1)).toEqual([{ type: "frame", picture: "/9j/AAAA" }, { type: "blind" }])
  expect(screen.getByTestId("bot-call")).toHaveAttribute("data-phase", "listening")
  dialog.unmount()
})

it("keeps the authorized camera and call uninterrupted when the screen picker is cancelled", async ({ onTestFinished }) => {
  onTestFinished(restoreVideo)
  const { dialog, camera, picker, getUserMedia, socket, sent, send, click, tick, video, encode, pixels, clearAudio } = await liveVideo()
  await act(async () => { click("Turn on camera") })
  tick()
  expect(sent.at(-1)).toEqual({ type: "frame", picture: "/9j/AAAA" })
  let finishPhoto!: BlobCallback
  vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementationOnce((done) => { finishPhoto = done })
  act(() => socket.say({ type: "asked", text: "Check" }))
  click("Share screen")
  expect(video).toHaveProperty("srcObject", camera.stream)
  pixels.fill(80)
  encode.mockReturnValue("data:image/jpeg;base64,/9j/BBBB")
  tick()
  expect(sent.slice(1)).toEqual([{ type: "frame", picture: "/9j/AAAA" }, { type: "frame", picture: "/9j/BBBB" }])
  await act(async () => { picker.reject(new DOMException("Cancelled", "NotAllowedError")) })
  await act(async () => {
    finishPhoto(new Blob(["photo"], { type: "image/jpeg" }))
    socket.say({ type: "answered", text: "Check", quick: "" })
  })
  expect(send).toHaveBeenCalledWith("bot", expect.stringContaining("Check"), [expect.objectContaining({ width: 720, height: 1280, thumbnailBlob: expect.any(Blob) })])
  expect(camera.track.stop).not.toHaveBeenCalled()
  expect(getUserMedia).toHaveBeenCalledOnce()
  expect(video).toHaveProperty("srcObject", camera.stream)
  expect(screen.getByRole("button", { name: "Turn off camera" })).toBeVisible()
  pixels.fill(160)
  encode.mockReturnValue("data:image/jpeg;base64,/9j/CCCC")
  tick()
  expect(sent.slice(1)).toEqual([{ type: "frame", picture: "/9j/AAAA" }, { type: "frame", picture: "/9j/BBBB" }, { type: "frame", picture: "/9j/CCCC" }, { type: "frame", picture: "/9j/CCCC", sharp: true }])
  expect(clearAudio).not.toHaveBeenCalled()
  expect(socket.readyState).toBe(WebSocket.OPEN)
  dialog.unmount()
  expect(camera.track.stop).toHaveBeenCalledOnce()
})

it.each(["camera off", "permission revoked", "hangup"])("discards screen grants arriving after %s while the picker was open", async (reason) => {
  try {
    const { dialog, camera, display, picker, click, video, sent, tick } = await liveVideo()
    await act(async () => { click("Turn on camera") })
    fireEvent.loadedData(video)
    click("Share screen")
    if (reason === "hangup") dialog.unmount()
    else if (reason === "camera off") click("Turn off camera")
    else {
      camera.track.readyState = "ended"
      act(() => { camera.track.dispatchEvent(new Event("ended")) })
    }
    await act(async () => { picker.resolve(display.stream) })
    fireEvent.loadedData(video)
    tick()
    expect(camera.track.stop).toHaveBeenCalledOnce()
    expect(display.track.stop).toHaveBeenCalledOnce()
    expect(sent.slice(1)).toEqual([{ type: "frame", picture: "/9j/AAAA" }, { type: "blind" }])
    if (reason !== "hangup") dialog.unmount()
  } finally {
    restoreVideo()
  }
})

it("sends a sharp picture once the view rests, now and then while it moves, and again after a lost connection", async ({ onTestFinished }) => {
  onTestFinished(restoreVideo)
  const { dialog, socket, sent, encode, pixels, click, tick } = await liveVideo(1080, 1920)
  await act(async () => { click("Turn on camera") })
  const frames = () => sent.splice(0).flatMap((message) => message.type === "frame" ? [[message.picture, message.sharp] as const] : [])
  let views = 0
  /** Another view, and one second. */
  const move = () => {
    pixels.fill(views++ % 2 ? 80 : 160)
    tick()
  }
  encode.mockImplementation(function (this: HTMLCanvasElement, _type, quality) { return `data:image/jpeg;base64,/9j/${this.width}q${String(quality).replace(".", "")}` })
  move()
  expect(frames()).toEqual([["/9j/360q06", undefined]])
  tick()
  tick()
  expect(frames()).toEqual([["/9j/720q075", true]])
  for (let i = 0; i < 4; i++) move()
  // The mock writes the same for every view, and only what is new is sent again.
  expect(frames().filter(([, sharp]) => sharp)).toEqual([["/9j/720q075", true]])
  encode.mockImplementation((_type, quality) => `data:image/jpeg;base64,/9j/${quality === 0.75 ? "A".repeat(400_000) : "small"}`)
  move()
  tick()
  expect(frames()).toEqual([["/9j/small", undefined], ["/9j/small", true]])
  act(() => socket.say({ type: "ready", duplex: true }))
  tick()
  expect(frames().at(-1)).toEqual(["/9j/small", true])
  dialog.unmount()
})

it("samples the first loaded frame once per granted source without waiting for a timer", async ({ onTestFinished }) => {
  onTestFinished(restoreVideo)
  const { dialog, display, picker, click, video, sent, draw, encode } = await liveVideo()
  fireEvent.loadedData(video)
  expect(draw).not.toHaveBeenCalled()
  await act(async () => { click("Turn on camera") })
  act(() => { vi.advanceTimersByTime(900) })
  fireEvent.loadedData(video)
  expect(sent.at(-1)).toEqual({ type: "frame", picture: "/9j/AAAA" })
  draw.mockClear()
  fireEvent.loadedData(video)
  act(() => { vi.advanceTimersByTime(100) })
  expect(draw).not.toHaveBeenCalled()
  click("Share screen")
  fireEvent.loadedData(video)
  expect(draw).not.toHaveBeenCalled()
  await act(async () => { picker.resolve(display.stream) })
  expect(sent.at(-1)).toEqual({ type: "blind" })
  encode.mockReturnValue("data:image/jpeg;base64,/9j/BBBB")
  fireEvent.loadedData(video)
  expect(sent.at(-1)).toEqual({ type: "frame", picture: "/9j/BBBB" })
  click("Stop sharing screen")
  fireEvent.loadedData(video)
  expect(sent.at(-1)).toEqual({ type: "blind" })
  expect(encode).toHaveBeenCalledTimes(2)
  dialog.unmount()
})

it("leaves the page usable, and goes on when it is made small", async () => {
  const onEnd = vi.fn()
  const press = vi.fn()
  render(<><button onClick={press}>Another chat</button><Call dm={dm} mode="voice" startSeq={0} messages={[]} onSend={vi.fn()} onEnd={onEnd} /></>)
  await screen.findByText("Listening")
  // A modal window would hide everything else from this query.
  fireEvent.click(screen.getByRole("button", { name: "Another chat" }))
  expect(press).toHaveBeenCalledOnce()
  expect(document.querySelector("[data-slot=dialog-overlay], [inert], [aria-hidden=true][data-base-ui-inert]")).toBeNull()

  const toggle = screen.getByRole("button", { name: "Make smaller" })
  toggle.focus()
  fireEvent.click(toggle)
  expect(screen.getByRole("button", { name: "Make bigger" })).toHaveFocus()
  expect(screen.getByRole("status")).toHaveTextContent("Listening")
  expect(screen.queryByRole("button", { name: "Turn on camera" })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole("button", { name: "Turn off microphone" }))
  expect(screen.getByRole("status")).toHaveTextContent("Microphone off")
  expect(recognizers.length).toBeGreaterThan(0)
  expect(onEnd).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole("button", { name: "Make bigger" }))
  fireEvent.keyDown(screen.getByRole("dialog", { name: "Coder" }), { key: "Escape" })
  fireEvent.click(screen.getByRole("button", { name: "End call" }))
  expect(onEnd).toHaveBeenCalledOnce()
})

it("can be moved, but not out of the screen, and not by its buttons", async () => {
  render(<Call dm={dm} mode="voice" startSeq={0} messages={[]} onSend={vi.fn()} onEnd={vi.fn()} />)
  await screen.findByText("Listening")
  const box = screen.getByRole("dialog", { name: "Coder" })
  const at = () => box.style.translate.split(" ").map(parseFloat)
  // First at the top right of 1000 x 800, 300 x 200 large.
  vi.spyOn(box.parentElement!, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 1000, 800))
  vi.spyOn(box, "getBoundingClientRect").mockImplementation(() => { const [x = 0, y = 0] = at(); return new DOMRect(700 + (x || 0), 50 + (y || 0), 300, 200) })
  const header = box.querySelector("header")!
  header.setPointerCapture = vi.fn()
  const drag = (from: Element, x: number, y: number) => {
    fireEvent.pointerDown(from, { button: 0, pointerId: 1, clientX: 800, clientY: 60 })
    fireEvent.pointerMove(header, { pointerId: 1, clientX: 800 + x, clientY: 60 + y })
    fireEvent.pointerUp(header, { pointerId: 1 })
  }
  drag(header, -200, 100)
  expect(at()).toEqual([-200, 100])
  drag(header, 0, 50)
  expect(at()).toEqual([-200, 150])
  drag(header, -2000, 2000)
  expect(at()).toEqual([-700, 550])
  drag(screen.getByRole("button", { name: "Make smaller" }), 300, 0)
  expect(at()).toEqual([-700, 550])
})

it("gives each bot its request with the picture it was about, and tells what comes back", async () => {
  const props = { dm, mode: "voice" as const, startSeq: 4, onEnd: vi.fn() }
  const { dialog, socket, sent, send, click, pixels, tick, encode } = await liveVideo()
  try {
    expect(screen.getByRole("dialog", { name: "Coder" })).toHaveTextContent("What you say goes to Coder")
    act(() => socket.say({ type: "ready", duplex: true, passes: true }))
    expect(screen.getByText("Listening")).toBeVisible()
    expect(screen.getByRole("dialog", { name: "Alook" })).toHaveTextContent("hands the rest to Coder")
    click("Turn on camera")
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    act(() => socket.say({ type: "asked", id: "t1", text: "What show is this" }))
    encode.mockReturnValue("data:image/jpeg;base64,/9j/BBBB")
    pixels.fill(200)
    act(() => socket.say({ type: "asked", id: "t2", text: "Rename it" }))
    act(() => socket.say({ type: "passed", task: "t2", text: "Rename the note", words: "Rename it", quick: "" }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    act(() => socket.say({ type: "passed", task: "t1", bot: { id: "lin", name: "Lin" }, text: "Find the show", words: "What show is this", quick: "Lin is looking." }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(send.mock.calls.map(([bot, , attachments]) => [bot, attachments?.length])).toEqual([["bot", 1], ["lin", 1]])
    expect(send.mock.calls[1]![1]).toMatch(/^🎙️ Find the show\n\n.*What show is this.*\n\n.*Lin is looking\./s)
    tick()
    const tasks = screen.getByRole("list", { name: "Given to bots" })
    expect(tasks).toHaveTextContent("Coder")
    expect(tasks).toHaveTextContent("Lin")

    // Many more wait meanwhile, and none goes out with a picture from another moment.
    for (let i = 0; i < 21; i++) act(() => socket.say({ type: "asked", id: `w${i}`, text: "And this" }))
    for (const task of ["w0", "w1", "w20"]) act(() => socket.say({ type: "passed", task, text: "And this", quick: "" }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(send.mock.calls.slice(2).map(([, , attachments]) => attachments?.length)).toEqual([undefined, 1, 1])

    send.mockClear()
    dialog.rerender(<Call {...props} onSend={send} messages={[old]} sideChats={[{ bot: "lin", working: true, messages: [
      { id: "r0", authorId: "lin", content: "Got it, let me look.", seq: 2, replyTo: { id: "sent" } }, { id: "r1", authorId: "lin", content: "Yang Bot", seq: 3, replyTo: { id: "sent" } },
    ] }]} />)
    expect(sent.filter(({ type }) => type === "reply")).toEqual([{ type: "reply", id: "r1", text: "Yang Bot", tasks: ["t1"] }])
    const said = within(screen.getByRole("list", { name: "What was said" }))
    expect(said.getAllByRole("listitem")[0]).toHaveTextContent("YouWhat show is this")
    expect(said.getAllByRole("listitem").at(-1)).toHaveTextContent("Yang Bot")
    act(() => socket.say({ type: "hearing", text: "And" }))
    expect(said.getAllByRole("listitem").at(-1)).toHaveTextContent("YouAnd")
    fireEvent.click(said.getByRole("button", { name: "Open in chat" }))
    expect(openChat).toHaveBeenCalledExactlyOnceWith("lin")
    expect(screen.getByRole("list", { name: "Given to bots" })).not.toHaveTextContent("Lin")
    // All is done, and the bot adds something without a quote.
    dialog.rerender(<Call {...props} onSend={send} messages={[old]} sideChats={[{ bot: "lin", working: false, messages: [
      { id: "r1", authorId: "lin", content: "Yang Bot", seq: 3, replyTo: { id: "sent" } }, { id: "r2", authorId: "lin", content: "It was on in 2025", seq: 40 },
    ] }]} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100) })
    expect(sent.filter(({ type }) => type === "reply").at(-1)).toMatchObject({ id: "r2", text: "It was on in 2025" })
  } finally {
    dialog.unmount()
    restoreVideo()
  }
})

it("shows how far each bot is, and gives a request with its picture to another bot", async () => {
  const { registry } = await createCommunityQueryOwner("viewer")
  const { actions } = registry.runtime.ws
  const idle = { botId: "bot", machineId: "m1", online: true, state: "idle" as const, clones: [] }
  actions.applyBotRuntimeSnapshot([idle, { botId: "lin", machineId: "m2", online: false, state: "offline", clones: [] }], [])
  const { dialog, socket, sent, send, click, encode, pixels, tick } = await liveVideo(720, 1280, registry)
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
  const progress = () => sent.filter(({ type }) => type === "progress").at(-1)
  const given = () => within(screen.getByRole("list", { name: "Given to bots" })).getAllByRole("listitem").map(({ textContent }) => textContent)
  try {
    act(() => socket.say({ type: "ready", duplex: true, passes: true, states: true }))
    expect(progress()).toEqual({ type: "progress", tasks: [], away: ["lin"] })
    click("Turn on camera")
    await settle()
    act(() => socket.say({ type: "asked", id: "t1", text: "What show is this" }))
    encode.mockReturnValue("data:image/jpeg;base64,/9j/BBBB")
    pixels.fill(200)
    tick()
    act(() => socket.say({ type: "passed", task: "t1", bot: { id: "lin", name: "Lin" }, text: "Find the show", words: "What show is this", quick: "" }))
    await settle()
    expect(given()).toEqual([expect.stringMatching(/Find the show.*can’t be reached/)])
    expect(progress()).toEqual({ type: "progress", tasks: [{ id: "t1", stage: "away" }], away: ["lin"] })

    act(() => socket.say({ type: "asked", id: "t2", text: "Yes, Coder" }))
    act(() => socket.say({ type: "passed", task: "t2", bot: { id: "bot", name: "Coder" }, text: "Find the show", words: "Yes, Coder", quick: "", instead: "t1" }))
    await settle()
    expect(given()).toEqual([expect.stringMatching(/Coder.*Find the show.*not started/)])
    const [first, note, second] = send.mock.calls
    expect(note).toEqual(["lin", expect.stringContaining("Coder does “Find the show” now"), undefined])
    expect(second![0]).toBe("bot")
    expect(second![1]).toMatch(/Find the show.*Lin had this at first.*What show is this/s)
    expect(second![2]![0]!.file).toBe(first![2]![0]!.file)
    act(() => { actions.applyBotRuntimeUpdate([{ ...idle, state: "working" }], []) })
    expect(given()).toEqual([expect.stringContaining("working on it")])
    expect(progress()).toEqual({ type: "progress", tasks: [{ id: "t2", stage: "begun" }], away: ["lin"] })
    // Without the connection for it, the page knows nothing about the bots.
    act(() => { actions.setConnectionStatus("reconnecting") })
    expect(given()).toEqual([expect.stringContaining("sent")])
    expect(progress()).toEqual({ type: "progress", tasks: [], away: [] })
  } finally {
    dialog.unmount()
    restoreVideo()
  }
})
