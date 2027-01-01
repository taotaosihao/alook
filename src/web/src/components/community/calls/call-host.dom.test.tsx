import { beforeEach, expect, it, vi } from "vitest"
import { callStore, type OpenCall } from "@/lib/community/calls/call-store"
import { meetingStore } from "@/lib/community/meetings/meeting-store"
import type { DM } from "@/lib/community/models/people"
import { act, fireEvent, render, renderHook, screen, waitFor } from "@/test/react-dom-harness"
import { useMeetingMayListen, useStartCall } from "@/hooks/community/use-open-call"
import { CallHost } from "./call-host"

const empty = vi.hoisted(() => [] as object[])
const parts = vi.hoisted(() => ({
  feeds: {} as Record<string, object[]>, feed: { hasMoreNewer: false, isLoading: false, isError: false, jumpToPresent: vi.fn() },
  accept: vi.fn(), setCallConversations: vi.fn(), openChat: vi.fn(), props: vi.fn(), error: vi.fn(), push: vi.fn(),
}))
const runtime = vi.hoisted(() => ({ ui: { actions: { setCallConversations: (ids: readonly string[]) => { parts.setCallConversations(ids) } } } }))
vi.mock("sonner", () => ({ toast: { error: parts.error } }))
vi.mock("@/contexts/community/current-user", () => ({ useCurrentUser: () => ({ id: "owner", name: "Owner", avatar: "O" }) }))
vi.mock("@/contexts/community/module-route", () => ({ useCommunityRouter: () => ({ push: parts.push }) }))
vi.mock("@/hooks/community/use-messages", () => ({ useDmMessages: (id: string) => ({ ...parts.feed, messages: parts.feeds[id] ?? empty }) }))
vi.mock("@/hooks/community/use-bot-clones", () => ({ useBotWorkingBadgeState: () => ({ isWorking: false }) }))
vi.mock("@/lib/community/calls/call-connection", () => ({ openCallChat: parts.openChat }))
vi.mock("@/hooks/community/use-dm-message-sender", () => ({ useDmMessageSender: () => ({ accept: parts.accept }) }))
vi.mock("@/stores/community/runtime", () => ({ useCommunityRuntime: () => runtime }))
vi.mock("./bot-call-dialog", () => ({ BotCallDialog: (props: { dm: DM; onEnd: () => void }) => {
  parts.props(props)
  return <div role="dialog" aria-label={props.dm.name}><button onClick={props.onEnd}>End</button></div>
} }))

const bot = (id: string, name: string): DM => ({ id, userId: `${id}-bot`, name, discriminator: "0001", avatar: name[0]!, avatarVersion: 0, status: "online", preview: "", peerKind: "bot" })
const call: OpenCall = { dm: bot("dm1", "Fern"), mode: "voice" }
const shown = () => parts.props.mock.lastCall![0] as { messages: { id: string }[]; startSeq: number; sideChats: { bot: string; messages: { id: string }[] }[]; small: boolean; onOpenChat: (bot: string) => void; onSend: (bot: string, content: string, attachments: undefined) => Promise<{ id: string; seq: number } | null> }

beforeEach(() => {
  vi.clearAllMocks()
  parts.feeds = {}
  Object.assign(parts.feed, { isLoading: false, isError: false })
  callStore.end()
})

it("goes on beside the pages with the chat of the call, and lets go of it at the end", async () => {
  const old = { id: "old", authorId: "dm1-bot", content: "Before", seq: 4 }
  parts.feeds.dm1 = [old]
  parts.feed.isLoading = true
  const view = render(<CallHost />)
  expect(screen.queryByRole("dialog")).toBeNull()
  act(() => callStore.start(call))
  await waitFor(() => expect(parts.setCallConversations).toHaveBeenLastCalledWith(["dm1"]))
  expect(screen.queryByRole("dialog")).toBeNull()
  // What came before the call is known once the chat is there.
  parts.feed.isLoading = false
  view.rerender(<CallHost />)
  act(() => callStore.shrink(false))
  expect(await screen.findByRole("dialog", { name: "Fern" })).toBeInTheDocument()
  parts.feeds.dm1 = [old, { id: "new", authorId: "dm1-bot", content: "Done", seq: 6 }]
  act(() => callStore.shrink(true))
  expect(shown()).toMatchObject({ small: true, startSeq: 4, sideChats: [] })
  expect(shown().messages.map(({ id }) => id)).toEqual(["old", "new"])

  parts.accept.mockReturnValue({ accepted: true, committed: Promise.resolve({ ok: true, message: { id: "sent", seq: 7 } }) })
  const { onSend } = shown()
  // Another bot gets something to do, and its chat is followed from then on.
  parts.openChat.mockResolvedValue("dm9")
  parts.feeds.dm9 = [{ id: "found", authorId: "lin", content: "Here it is", seq: 2 }]
  await act(async () => { expect(await onSend("lin", "Find it", undefined)).toEqual({ id: "sent", seq: 7 }) })
  expect(parts.accept).toHaveBeenCalledWith(expect.objectContaining({ dmId: "dm9", content: "Find it" }))
  await waitFor(() => expect(shown().sideChats).toMatchObject([{ bot: "lin", messages: [{ id: "found" }], working: false }]))
  expect(parts.setCallConversations).toHaveBeenLastCalledWith(["dm1", "dm9"])

  // The chat of a bot opens beside the call, which gets out of the way.
  act(() => callStore.shrink(false))
  act(() => { shown().onOpenChat("lin") })
  expect(parts.push).toHaveBeenLastCalledWith("/c/me/dm9")
  expect(shown().small).toBe(true)
  act(() => { shown().onOpenChat("dm1-bot") })
  expect(parts.push).toHaveBeenLastCalledWith("/c/me/dm1")
  shown().onOpenChat("nobody")
  expect(parts.push).toHaveBeenCalledTimes(2)

  fireEvent.click(screen.getByRole("button", { name: "End" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(parts.setCallConversations).toHaveBeenLastCalledWith([])
  // What was said just before hanging up.
  await expect(onSend("dm1-bot", "Send it", undefined)).resolves.toEqual({ id: "sent", seq: 7 })
  expect(parts.accept).toHaveBeenLastCalledWith(expect.objectContaining({ dmId: "dm1", content: "Send it", author: { id: "owner", name: "Owner", avatar: "O" } }))
  parts.accept.mockImplementation(() => { throw new DOMException("offline", "AbortError") })
  await expect(onSend("dm1-bot", "Again", undefined)).resolves.toBeNull()

  act(() => callStore.start(call))
  view.unmount()
  expect(callStore.read().call).toBeNull()
})

it("gives up when the chat cannot be loaded", async () => {
  parts.feed.isError = true
  render(<CallHost />)
  act(() => callStore.start(call))
  await waitFor(() => expect(parts.error).toHaveBeenCalledWith("The chat could not be loaded. Try again."))
  expect(callStore.read().call).toBeNull()
})

it("keeps to one call, and shares the microphone with no meeting", () => {
  const start = renderHook(() => useStartCall()).result.current
  const mayListen = renderHook(() => useMeetingMayListen()).result.current
  expect(mayListen()).toBe(true)
  start(call)
  callStore.shrink(true)
  start({ ...call, dm: bot("dm2", "Moss") })
  expect(callStore.read()).toMatchObject({ call: { dm: { id: "dm1" } }, small: false })
  expect(parts.error).toHaveBeenLastCalledWith("The call with Fern is still going on.")
  expect(mayListen()).toBe(false)
  callStore.end()

  const recording = vi.spyOn(meetingStore, "read").mockReturnValue({ openId: null, aloud: false, recording: { meetingId: "m", phase: "recording" } })
  start(call)
  expect(callStore.read().call).toBeNull()
  recording.mockReturnValue({ openId: null, aloud: false, recording: { meetingId: "m", phase: "stopped" } })
  start(call)
  expect(callStore.read().call).toBe(call)
  recording.mockRestore()
})
