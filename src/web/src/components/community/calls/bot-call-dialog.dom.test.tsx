import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { DM } from "@/lib/community/models/people"
import { act, fireEvent, render, screen, waitFor } from "@/test/react-dom-harness"
import { BotCallDialog } from "./bot-call-dialog"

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
  vi.stubGlobal("SpeechSynthesisUtterance", class { onend?: () => void; lang = ""; constructor(readonly text: string) {} })
  vi.stubGlobal("speechSynthesis", { cancel: vi.fn(), speak: (utterance: { text: string; onend?: () => void }) => { spoken.push(utterance.text); utterance.onend?.() } })
})
afterEach(() => { vi.unstubAllGlobals() })

const old = { id: "old", authorId: "bot", content: "Earlier reply", seq: 4 }

it("sends what was said as a message and reads only replies from this call", async () => {
  const send = vi.fn().mockResolvedValue(true)
  const props = { dm, mode: "voice" as const, startSeq: 4, onSend: send, onEnd: vi.fn() }
  const view = render(<BotCallDialog {...props} messages={[old]} />)
  expect(await screen.findByText("Listening")).toBeVisible()
  act(() => recognizers.at(-1)!.hear("Run the tests"))
  await waitFor(() => expect(send).toHaveBeenCalledOnce(), { timeout: 3_000 })
  expect(send.mock.calls[0]).toEqual([expect.stringMatching(/^🎙️ Run the tests\n\n\(Voice call:/), undefined])
  expect(await screen.findByText("Coder is working on it…")).toBeVisible()

  view.rerender(<BotCallDialog {...props} messages={[old, { id: "new", authorId: "bot", content: "**All** passed", seq: 6 }]} />)
  await waitFor(() => expect(spoken).toEqual(["All passed"]))
  expect(await screen.findByText("Listening")).toBeVisible()

  act(() => recognizers.at(-1)!.hear("Thanks"))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2), { timeout: 3_000 })
  expect(send.mock.calls[1]).toEqual(["🎙️ Thanks", undefined])

  fireEvent.click(screen.getByRole("button", { name: "End call" }))
  expect(props.onEnd).toHaveBeenCalledOnce()
  view.unmount()
  expect(recognizers.every((recognizer) => !recognizer.running)).toBe(true)
})

it("offers typing when the browser has no speech recognition", async () => {
  vi.stubGlobal("SpeechRecognition", undefined)
  const send = vi.fn().mockResolvedValue(true)
  render(<BotCallDialog dm={dm} mode="voice" startSeq={0} messages={[]} onSend={send} onEnd={vi.fn()} />)
  expect(await screen.findByRole("alert")).toHaveTextContent("Speech recognition isn’t available here.")
  fireEvent.change(screen.getByRole("textbox", { name: "Type a message" }), { target: { value: "Hello" } })
  fireEvent.click(screen.getByRole("button", { name: "Send" }))
  await waitFor(() => expect(send).toHaveBeenCalledWith(expect.stringContaining("🎙️ Hello"), undefined))
})

it("opens the camera for a video call and closes it at the end", async () => {
  const stopTrack = vi.fn()
  const track = { stop: stopTrack, addEventListener: vi.fn() }
  const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [track], getVideoTracks: () => [track] })
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } })
  Object.defineProperty(HTMLMediaElement.prototype, "srcObject", { configurable: true, writable: true, value: null })
  const view = render(<BotCallDialog dm={dm} mode="video" startSeq={0} messages={[]} onSend={vi.fn()} onEnd={vi.fn()} />)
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
  const send = vi.fn().mockResolvedValue(true)
  render(<BotCallDialog dm={dm} mode="voice" startSeq={4} messages={[old]} onSend={send} onEnd={vi.fn()} />)
  await screen.findByText("Listening")
  act(() => recognizers.at(-1)!.hear("Is the build ok?"))
  await waitFor(() => expect(spoken.join(" ")).toBe("Looks fine. Let me check."), { timeout: 3_000 })
  expect(screen.getByTestId("bot-call-quick")).toHaveTextContent("Looks fine. Let me check.")
  expect(JSON.parse(String(fetchQuick.mock.calls[0]![1]!.body))).toEqual({
    botUserId: "bot", text: "Is the build ok?", pictures: [], history: [{ role: "assistant", text: "Earlier reply" }],
  })
  await waitFor(() => expect(send).toHaveBeenCalledOnce())
  expect(send.mock.calls[0]![0]).toMatch(/^🎙️ Is the build ok\?\n\n> ⚡ Looks fine\. Let me check\.\n\n\(⚡ is your quick thinking/)
})

it("stops asking for quick answers when the server has none", async () => {
  vi.stubGlobal("SpeechRecognition", undefined)
  const send = vi.fn().mockResolvedValue(true)
  render(<BotCallDialog dm={dm} mode="voice" startSeq={0} messages={[]} onSend={send} onEnd={vi.fn()} />)
  for (const text of ["One", "Two"]) {
    fireEvent.change(await screen.findByRole("textbox", { name: "Type a message" }), { target: { value: text } })
    fireEvent.click(screen.getByRole("button", { name: "Send" }))
    await waitFor(() => expect(send).toHaveBeenLastCalledWith(expect.stringContaining(`🎙️ ${text}`), undefined))
  }
  expect(fetchQuick).toHaveBeenCalledOnce()
})
