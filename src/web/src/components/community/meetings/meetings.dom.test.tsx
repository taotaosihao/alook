import { afterEach, beforeEach, expect, it, vi } from "vitest"
import "fake-indexeddb/auto"
import { QueryClient } from "@tanstack/react-query"
import { COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION } from "@alook/shared"
import type { MeetingDetail, MeetingLine, MeetingNote, MeetingSetup } from "@alook/shared/community-meeting"
import type { MeetingServerMessage } from "@alook/shared/community-meeting-live"
import { nothingShared } from "@/lib/community/meetings/computer"
import { meetingStore } from "@/lib/community/meetings/meeting-store"
import { keepPart } from "@/lib/community/meetings/screen-recordings"
import { CommunityTestProvider } from "@/test/community-owner-fixture"
import { act, fireEvent, render, screen, waitFor, within } from "@/test/react-dom-harness"
import { Button } from "@/components/ui/button"
import { CallMenu } from "../calls/call-menu"
import { MeetingHost } from "./meeting-host"
import { MeetingList } from "./meeting-list"

const botQuery = vi.hoisted(() => ({ useBots: vi.fn() }))
vi.mock("@/hooks/community/use-bots", () => botQuery)
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock("sonner", () => ({ toast }))

const root = "/api/community/meetings"
const at = "2026-12-28T09:00:00.000Z"
const note = (key: string, kind: MeetingNote["kind"], text: string, change: Partial<MeetingNote> = {}): MeetingNote => ({ key, version: 1, kind, text, basis: [], author: "bot", confirmedAt: null, createdAt: at, ...change })
const line = (seq: number, text: string, change: Partial<MeetingLine> = {}): MeetingLine => ({ seq, rev: seq, kind: "speech", speaker: "1", text, startMs: seq * 1_000, endMs: seq * 1_000 + 900, botId: null, edited: false, createdAt: at, ...change } as MeetingLine)
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { [COMMUNITY_CONTRACT_HEADER]: String(COMMUNITY_CONTRACT_VERSION) } })
const setupInfo: MeetingSetup = { transcribers: [{ id: "a", model: "model-a", host: "a.example", live: true, speakers: true }] } as MeetingSetup

class FakeSocket extends EventTarget {
  static last: FakeSocket | null = null
  constructor(readonly url: string) { super(); FakeSocket.last = this; queueMicrotask(() => this.dispatchEvent(new Event("open"))) }
  send() { /* The page only listens here. */ }
  close() { /* Nothing answers. */ }
  tell(message: MeetingServerMessage) { act(() => { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })) }) }
}

function setup({ notes = [], lines = [], refuse = false, info = setupInfo }: { notes?: MeetingNote[]; lines?: MeetingLine[]; refuse?: boolean; info?: MeetingSetup } = {}) {
  let meeting = { id: "m1", title: "周会", state: "paused", botId: "bot", projectPath: "/work", speakers: { 1: "老张" }, notes, createdAt: at, endedAt: null } as unknown as MeetingDetail
  const api = vi.fn((path: string, init: RequestInit = {}) => {
    const url = new URL(path, "https://alook.test")
    const rest = url.pathname.slice(root.length + 1)
    const method = init.method ?? "GET"
    if (rest === "setup") return json(info)
    if (method === "GET" && rest === "") return json({ meetings: [meeting], nextCursor: null })
    if (method === "GET" && rest === "m1") return json({ meeting })
    if (method === "GET" && rest === "m1/lines") return json({ lines: lines.filter(({ rev }) => rev > Number(url.searchParams.get("after"))), more: false })
    if (rest === "m1/connect") return json({ key: "ticket" })
    if (refuse) return json({ contractVersion: COMMUNITY_CONTRACT_VERSION, error: { code: "idempotency_conflict", message: "this note has changed", retryable: false } }, 409)
    if (method === "PATCH" && rest === "m1") {
      const { ended, speakers } = JSON.parse(String(init.body)) as { ended?: true; speakers?: Record<string, string> }
      meeting = { ...meeting, ...(ended ? { state: "ended" } : {}), ...(speakers ? { speakers } : {}) }
    }
    if (method === "POST" && rest === "") return json({ meeting }, 201)
    return json(rest.endsWith("hand-off") ? { message: { channelId: "dm", seq: 4 } } : { ok: true })
  })
  vi.stubGlobal("fetch", api)
  vi.stubGlobal("WebSocket", FakeSocket)
  render(<CommunityTestProvider userId="owner" client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><CallMenu dm={{ id: "dm", userId: "bot", name: "Fern", discriminator: "0001", avatar: "F", avatarVersion: 0, status: "online", preview: "" }} trigger={<Button>Call</Button>} /><MeetingList /><MeetingHost /></CommunityTestProvider>)
  const writes = () => api.mock.calls.flatMap(([path, init]) => init?.method && init.method !== "GET" && !path.endsWith("/connect") ? [[init.method, path.slice(root.length), init.body ? JSON.parse(String(init.body)) as unknown : undefined]] : [])
  return { api, writes, lines }
}
async function openStart() {
  fireEvent.click(await screen.findByRole("button", { name: "Call" }))
  fireEvent.click(await screen.findByRole("menuitem", { name: /^Listen in on a meeting/ }))
}
async function openPanel() {
  fireEvent.click(await screen.findByRole("button", { name: /周会/ }))
  const panel = within(await screen.findByTestId("meeting-panel"))
  await panel.findByText("Fern is following")
  return panel
}

beforeEach(() => { botQuery.useBots.mockReturnValue({ bots: [{ id: "bot", name: "Fern", machineId: "m", isActive: true, runtime: "codex-cli" }, { id: "second", name: "Moss", machineId: "m", isActive: true, runtime: "claude" }] }) })
afterEach(() => { Reflect.deleteProperty(navigator, "userAgentData"); Reflect.deleteProperty(navigator, "mediaDevices"); meetingStore.leave(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks() })

it("starts only after everyone agreed, and names the service that gets the sound", async () => {
  const start = vi.spyOn(meetingStore, "record").mockImplementation(() => undefined)
  const { writes } = setup()
  await openStart()
  const dialog = within(await screen.findByRole("dialog", { name: "Listen in on a meeting" }))
  expect(await dialog.findByText("Sound goes to model-a · a.example to become text.")).toBeTruthy()
  const go = dialog.getByRole<HTMLButtonElement>("button", { name: "Start listening" })
  expect(go.disabled).toBe(true)
  fireEvent.change(dialog.getByLabelText("Project folder"), { target: { value: " /work " } })
  fireEvent.click(dialog.getByRole("checkbox"))
  await waitFor(() => { expect(go.disabled).toBe(false) })
  fireEvent.click(go)
  await waitFor(() => { expect(start).toHaveBeenCalledWith("m1", "周会", expect.any(Function), nothingShared, { owner: "owner", onStill: expect.any(Function) }) })
  expect(writes()).toEqual([["POST", "", { botId: "bot", title: "", projectPath: "/work", language: "en", transcriberId: "a", consent: true }]])
  await screen.findByTestId("meeting-panel")
})

it("asks for the computer's sound before anything is saved, and says what went wrong", async () => {
  const start = vi.spyOn(meetingStore, "record").mockImplementation(() => undefined)
  const picture = { stop: vi.fn() }, sound = { stop: vi.fn() }
  const share = (audio: object[]) => ({ getVideoTracks: () => [picture], getAudioTracks: () => audio })
  vi.stubGlobal("MediaStream", class { constructor(readonly tracks: object[]) {} })
  const getDisplayMedia = vi.fn()
  Object.defineProperties(navigator, { userAgentData: { configurable: true, value: { mobile: false } }, mediaDevices: { configurable: true, value: { getDisplayMedia } } })
  const { writes } = setup()
  await openStart()
  const dialog = within(await screen.findByRole("dialog", { name: "Listen in on a meeting" }))
  fireEvent.click(await dialog.findByRole("checkbox", { name: "Everyone in the meeting agrees to being recorded and transcribed" }))
  const go = dialog.getByRole<HTMLButtonElement>("button", { name: "Start listening" })
  await waitFor(() => { expect(go.disabled).toBe(false) })
  getDisplayMedia.mockRejectedValueOnce(new DOMException("no", "NotAllowedError"))
  fireEvent.click(go)
  await dialog.findByText(/^Nothing was chosen/)
  getDisplayMedia.mockResolvedValueOnce(share([]))
  fireEvent.click(go)
  await dialog.findByText(/^No computer sound came through/)
  expect(writes()).toEqual([])
  getDisplayMedia.mockResolvedValueOnce(share([sound]))
  fireEvent.click(go)
  await waitFor(() => { expect(start).toHaveBeenCalledWith("m1", "周会", expect.any(Function), { sound: { tracks: [sound] }, picture: null }, expect.anything()) })
  expect(picture.stop).toHaveBeenCalledTimes(2)
  expect(sound.stop).not.toHaveBeenCalled()
  // Resuming asks again, unless the owner no longer wants it.
  const panel = within(await screen.findByTestId("meeting-panel"))
  fireEvent.click(await panel.findByRole("checkbox", { name: "Also record what this computer plays" }))
  fireEvent.click(panel.getByRole("button", { name: "Resume" }))
  await waitFor(() => { expect(start).toHaveBeenLastCalledWith("m1", "周会", expect.any(Function), nothingShared, expect.anything()) })
  expect(getDisplayMedia).toHaveBeenCalledTimes(3)
  fireEvent.click(panel.getByRole("checkbox", { name: "Also record what this computer plays" }))
})

it("asks again whether everyone agrees when the picture is recorded too", async () => {
  Object.defineProperties(navigator, { userAgentData: { configurable: true, value: { mobile: false } }, mediaDevices: { configurable: true, value: { getDisplayMedia: vi.fn() } } })
  setup()
  await openStart()
  const dialog = within(await screen.findByRole("dialog", { name: "Listen in on a meeting" }))
  fireEvent.click(await dialog.findByRole("checkbox", { name: "Everyone in the meeting agrees to being recorded and transcribed" }))
  const go = dialog.getByRole<HTMLButtonElement>("button", { name: "Start listening" })
  await waitFor(() => { expect(go.disabled).toBe(false) })
  fireEvent.click(dialog.getByRole("checkbox", { name: "Record the picture and let the bot see it" }))
  expect(go.disabled).toBe(true)
  fireEvent.click(dialog.getByRole("checkbox", { name: "Everyone in the meeting agrees to being recorded, filmed and transcribed" }))
  expect(go.disabled).toBe(false)
  fireEvent.click(dialog.getByRole("checkbox", { name: "Record the picture and let the bot see it" }))
})

it("shows what was on screen, and plays the recording of this device from any line", async () => {
  vi.stubGlobal("URL", class extends URL { static createObjectURL = () => "blob:part"; static revokeObjectURL = () => undefined })
  await keepPart({ owner: "owner", meetingId: "m1", startMs: 0 }, new Blob(["film"]))
  setup({ lines: [line(1, "看这一页"), line(2, "one.jpg", { kind: "picture", speaker: null }), line(60, "没录到的")] })
  const panel = await openPanel()
  const still = await panel.findByRole<HTMLImageElement>("img", { name: "What the meeting showed" })
  expect(new URL(still.src).pathname).toBe("/api/community/meetings/m1/pictures/2")
  fireEvent.click(await panel.findByRole("button", { name: "Play the recording from here" }))
  const video = await panel.findByLabelText<HTMLVideoElement>("Play the recording from here", { selector: "video" })
  expect(video.src).toBe("blob:part")
  fireEvent.loadedMetadata(video)
  expect(video.currentTime).toBe(1)
  fireEvent.click(panel.getByRole("button", { name: "Close the recording" }))
  expect(panel.queryByLabelText("Play the recording from here", { selector: "video" })).toBeNull()
})

it.each([["the bot cannot take part", "opencode", setupInfo], ["no service is set up", "codex-cli", { transcribers: [] } as unknown as MeetingSetup]])("offers no meeting when %s", async (_, runtime, info) => {
  botQuery.useBots.mockReturnValue({ bots: [{ id: "bot", name: "Fern", machineId: "m", isActive: true, runtime }] })
  setup({ info })
  await screen.findByRole("button", { name: /周会/ })
  expect(screen.queryByRole("button", { name: "Listen in on a meeting" })).toBeNull()
})

it("confirms exactly the version on screen, and only a click hands it to the bot", async () => {
  const { writes } = setup({ notes: [note("q", "ask", "问清楚上线日期"), note("p", "proposal", "先灰度"), note("p", "proposal", "先灰度一周", { version: 2 })] })
  const panel = await openPanel()
  const plans = within(panel.getByRole("region", { name: "Proposals" }))
  expect(plans.queryByText("先灰度")).toBeNull()
  expect(within(panel.getByRole("region", { name: "Worth asking now" })).queryByRole("button", { name: "Confirm" })).toBeNull()
  fireEvent.click(plans.getByRole("button", { name: "Confirm" }))
  await waitFor(() => { expect(writes()).toEqual([["POST", "/m1/notes/p/confirm", { version: 2 }]]) })
  fireEvent.click(plans.getByRole("button", { name: "Rewrite" }))
  fireEvent.change(plans.getByRole("textbox", { name: "Rewrite" }), { target: { value: "先灰度三天" } })
  fireEvent.click(plans.getByRole("button", { name: "Confirm this text" }))
  await waitFor(() => { expect(writes().at(-1)).toEqual(["POST", "/m1/notes/p/confirm", { version: 2, text: "先灰度三天" }]) })
  fireEvent.click(await plans.findByRole("button", { name: "Have the bot do it" }))
  await waitFor(() => { expect(writes().at(-1)).toEqual(["POST", "/m1/notes/p/hand-off", { version: 2 }]) })
  expect(toast.success).toHaveBeenCalledWith("Sent to your chat with Fern")
})

it("shows what the owner confirmed when the bot now thinks otherwise, and says when a note moved on", async () => {
  setup({ refuse: true, notes: [note("p", "proposal", "先灰度", { confirmedAt: at }), note("p", "proposal", "直接全量", { version: 2 })] })
  const panel = await openPanel()
  expect(panel.getByText("You confirmed: 先灰度. This has changed, please look again.")).toBeTruthy()
  fireEvent.click(panel.getByRole("button", { name: "Confirm" }))
  await waitFor(() => { expect(toast.error).toHaveBeenCalledWith("This has just changed. Look at it again first.") })
})

it("follows the conversation and lets the owner correct who spoke", async () => {
  const { lines, writes, api } = setup({ lines: [line(1, "下周上线"), line(2, "", { kind: "gap", speaker: null, startMs: 2_000, endMs: 14_000 })] })
  const panel = await openPanel()
  await panel.findByText("下周上线")
  expect(panel.getByText("12 s of sound missing")).toBeTruthy()
  FakeSocket.last!.tell({ type: "words", speaker: null, text: "我觉得" })
  expect(panel.getByText("我觉得")).toBeTruthy()
  lines.push(line(3, "我觉得太赶", { speaker: "2" }))
  FakeSocket.last!.tell({ type: "changed" })
  await panel.findByText("我觉得太赶")
  expect(panel.queryByText("我觉得")).toBeNull()
  expect(api.mock.calls.filter(([path]) => path.includes("/lines?")).at(-1)![0]).toContain("after=2")
  expect(panel.getByText("Voice 2")).toBeTruthy()
  fireEvent.click(panel.getAllByRole("button", { name: "Correct" })[1]!)
  fireEvent.change(panel.getByRole("textbox", { name: "Transcript text" }), { target: { value: "我觉得太急" } })
  fireEvent.change(panel.getByRole("textbox", { name: "Name" }), { target: { value: "小李" } })
  fireEvent.click(panel.getByRole("button", { name: "Save changes" }))
  await waitFor(() => { expect(writes()).toEqual([["PATCH", "/m1/lines/3", { text: "我觉得太急" }], ["PATCH", "/m1", { speakers: { 1: "老张", 2: "小李" } }]]) })
  await panel.findByText("小李")
})

it("says when the bot is not listening and lets the owner ask or switch", async () => {
  const { writes } = setup()
  const panel = await openPanel()
  await waitFor(() => { expect(FakeSocket.last).not.toBeNull() })
  FakeSocket.last!.tell({ type: "bot", state: "away" })
  expect(panel.getByRole("alert").textContent).toBe("Fern is not listening because its computer is offline. The transcript is still saved.")
  FakeSocket.last!.tell({ type: "service", state: "failed" })
  expect(panel.getByText("The transcription service has stopped. Pause and resume to try again.")).toBeTruthy()
  fireEvent.change(panel.getByRole("textbox", { name: "Question" }), { target: { value: "预算多少" } })
  fireEvent.click(panel.getByRole("button", { name: "Send" }))
  await waitFor(() => { expect(writes()).toEqual([["POST", "/m1/questions", { text: "预算多少" }]]) })
})

it("ends only after a second look, and can delete afterwards", async () => {
  const { writes } = setup()
  const panel = await openPanel()
  fireEvent.click(panel.getByRole("button", { name: "Stop listening" }))
  const sure = within(await screen.findByRole("dialog", { name: "Stop listening?" }))
  expect(writes()).toEqual([])
  fireEvent.click(sure.getByRole("button", { name: "Stop listening" }))
  await panel.findByText("Finished listening")
  expect(writes()).toEqual([["PATCH", "/m1", { ended: true }]])
  fireEvent.click(panel.getByRole("button", { name: "Delete" }))
  fireEvent.click(within(await screen.findByRole("dialog", { name: "Delete the record of this meeting?" })).getByRole("button", { name: "Delete" }))
  await waitFor(() => { expect(screen.queryByTestId("meeting-panel")).toBeNull() })
  expect(writes().at(-1)).toEqual(["DELETE", "/m1", undefined])
})

it("goes on recording in the phone's own service and finds it again after a reload", async () => {
  const bridge = { postMessage: vi.fn(), onmessage: null as ((event: { data: string }) => void) | null }
  vi.stubGlobal("alookMeetingRecorder", bridge)
  setup()
  await waitFor(() => { expect(bridge.postMessage).toHaveBeenCalledWith(JSON.stringify({ type: "state" })) })
  act(() => { bridge.onmessage?.({ data: JSON.stringify({ meetingId: "m1", phase: "silenced" }) }) })
  fireEvent.click(await screen.findByRole("button", { name: "No sound: a call or another app is using the microphone" }))
  const panel = within(await screen.findByTestId("meeting-panel"))
  fireEvent.click(await panel.findByRole("button", { name: "Pause" }))
  expect(bridge.postMessage).toHaveBeenLastCalledWith(JSON.stringify({ type: "stop" }))
  let give: (address: string) => void = () => undefined
  act(() => { meetingStore.record("m1", "周会", () => new Promise((resolve) => { give = resolve })) })
  fireEvent.click(await panel.findByRole("button", { name: "Pause" }))
  await act(async () => { give("wss://alook.test/m"); await Promise.resolve() })
  expect(bridge.postMessage).toHaveBeenLastCalledWith(JSON.stringify({ type: "stop" }))
})
