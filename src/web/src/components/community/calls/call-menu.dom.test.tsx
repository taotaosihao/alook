import { beforeEach, expect, it, vi } from "vitest"
import { Button } from "@/components/ui/button"
import type { DM } from "@/lib/community/models/people"
import { act, fireEvent, render, screen, waitFor, within } from "@/test/react-dom-harness"
import { callStore } from "@/lib/community/calls/call-store"
import { CallMenu } from "./call-menu"

const parts = vi.hoisted(() => ({
  bots: [] as object[], botId: null as string | null, dms: [] as object[], onPhone: false,
  choose: vi.fn(), start: vi.fn(), openChat: vi.fn(), openPhone: vi.fn(), error: vi.fn(),
}))
vi.mock("sonner", () => ({ toast: { error: parts.error } }))
vi.mock("@/hooks/community/use-bots", () => ({ useBots: () => ({ bots: parts.bots }) }))
vi.mock("@/hooks/community/use-dms", () => ({ useDms: () => ({ dms: parts.dms }) }))
vi.mock("@/hooks/community/use-default-bot", () => ({ useDefaultBot: () => ({ botId: parts.botId, isPending: false, choose: parts.choose }) }))
vi.mock("@/hooks/community/use-meetings", () => ({ useMeetingBots: () => [], useMeetingSetup: () => ({ data: undefined }) }))
vi.mock("@/hooks/community/use-open-call", () => ({ useStartCall: () => parts.start, useMeetingMayListen: () => () => true }))
vi.mock("@/lib/community/calls/call-connection", () => ({ openCallChat: parts.openChat }))
vi.mock("@/lib/community/phone-tools", () => ({ usePhoneTools: () => parts.onPhone }))
vi.mock("../machines/tools-menu", () => ({ useOpenPhoneTool: () => parts.openPhone }))

const fern = { id: "fern", name: "Fern" }
const lin = { id: "lin", name: "Lin" }
const dm: DM = { id: "dm1", userId: "fern", name: "Fern", discriminator: "0001", avatar: "F", avatarVersion: 0, status: "online", preview: "", peerKind: "bot" }
const pick = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name: "Call" }))
  fireEvent.click(await screen.findByRole("menuitem", { name }))
}

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(parts, { bots: [fern, lin], botId: null, dms: [dm], onPhone: false })
  parts.choose.mockResolvedValue(undefined)
})

it("calls the bot of the chat, and sends the call helper to the phone", async () => {
  const view = render(<CallMenu dm={dm} trigger={<Button>Call</Button>} />)
  await pick("Start video call")
  expect(parts.start).toHaveBeenCalledWith({ mode: "video", dm })
  // It works on the phone only, and says so.
  await pick("Call helper In the Alook app on your Android phone")
  expect(screen.getByRole("menuitem", { name: /Call helper/ })).toHaveAttribute("aria-disabled", "true")
  expect(parts.openPhone).not.toHaveBeenCalled()
  parts.onPhone = true
  view.rerender(<CallMenu dm={dm} trigger={<Button>Call</Button>} />)
  fireEvent.click(screen.getByRole("menuitem", { name: "Call helper The AI gives you hints, or talks for you" }))
  expect(parts.openPhone).toHaveBeenCalledWith("call")
  fireEvent.click(screen.getByRole("button", { name: "Call" }))
  await screen.findByRole("menuitem", { name: /Call helper/ })
  expect(screen.getByRole("group", { name: "Talk with Alook" })).toHaveTextContent("Start voice callStart video call")
  expect(screen.queryByRole("menuitem", { name: /Default bot/ })).toBeNull()
})

it("asks once which bot is the default, and then goes on with the call", async () => {
  render(<CallMenu trigger={<Button>Call</Button>} />)
  await pick("Start voice call")
  const dialog = within(await screen.findByRole("dialog", { name: "Choose a default bot" }))
  parts.choose.mockRejectedValueOnce(new Error("offline"))
  fireEvent.click(dialog.getByRole("button", { name: "Lin" }))
  expect(await dialog.findByRole("alert")).toHaveTextContent("That was not saved.")
  expect(parts.start).not.toHaveBeenCalled()
  parts.openChat.mockResolvedValue("dm2")
  fireEvent.click(dialog.getByRole("button", { name: "Lin" }))
  await waitFor(() => expect(parts.start).toHaveBeenCalledWith({ mode: "voice", dm: expect.objectContaining({ id: "dm2", userId: "lin", name: "Lin" }) }))
  expect(parts.choose).toHaveBeenLastCalledWith("lin")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
})

it("uses the chosen bot, or the only one, without asking", async () => {
  parts.botId = "fern"
  const view = render(<CallMenu trigger={<Button>Call</Button>} />)
  await pick("Start voice call")
  await waitFor(() => expect(parts.start).toHaveBeenCalledWith({ mode: "voice", dm }))
  await pick("Default bot Fern")
  expect(within(await screen.findByRole("dialog")).getByRole("button", { name: "Fern", pressed: true })).toBeVisible()
  view.unmount()

  Object.assign(parts, { bots: [lin], botId: null })
  parts.openChat.mockRejectedValue(new Error("offline"))
  render(<CallMenu trigger={<Button>Call</Button>} />)
  await pick("Start voice call")
  await waitFor(() => expect(parts.error).toHaveBeenCalledWith("The chat could not be loaded. Try again."))
  await act(async () => { await Promise.resolve() })
  expect(screen.queryByRole("dialog")).toBeNull()
})

it("does not start a call for whoever signs in while the chat is being opened", async () => {
  Object.assign(parts, { bots: [lin] })
  let open: (id: string) => void
  parts.openChat.mockReturnValue(new Promise((resolve) => { open = resolve }))
  const leave = callStore.attach()
  render(<CallMenu trigger={<Button>Call</Button>} />)
  await pick("Start voice call")
  await waitFor(() => expect(parts.openChat).toHaveBeenCalledOnce())
  leave()
  const leaveAgain = callStore.attach()
  await act(async () => { open("dm2") })
  expect(parts.start).not.toHaveBeenCalled()
  leaveAgain()
})
