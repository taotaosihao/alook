import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION } from "@alook/shared/community-contract"
import { useChatTerminal, type TerminalBot } from "@/hooks/community/use-terminal-preview"
import { tid } from "@/lib/community/testids"
import { communityKeys } from "@/lib/query-keys"
import { act, fireEvent, render } from "@/test/react-dom-harness"
import { CommunityTestProvider } from "@/test/community-owner-fixture"
import { createCommunityQueryOwner } from "@/test/community-query-owner"
import { TerminalPreview } from "./terminal-preview"

const fetchScreen = vi.fn<typeof fetch>()
const reply = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { [COMMUNITY_CONTRACT_HEADER]: String(COMMUNITY_CONTRACT_VERSION) } })
const members: TerminalBot[] = [{ userId: "claude", name: "Coder" }, { userId: "ssh-1", name: "Remote" }, { userId: "ssh-2", name: "Builder" }]
const bots = [{ id: "claude", runtime: "claude" }, { id: "ssh-1", runtime: "claude-ssh-tui" }, { id: "ssh-2", runtime: "claude-ssh-tui" }]

function Chat({ people }: { people: TerminalBot[] }) {
  const terminal = useChatTerminal("ch-1", people)
  return <>
    {terminal.open && <TerminalPreview channelId="ch-1" bots={terminal.bots} onClose={terminal.toggle!} />}
    {terminal.toggle && <button type="button" onClick={terminal.toggle}>terminal</button>}
  </>
}

async function chat(people = members) {
  const owner = await createCommunityQueryOwner("terminal-owner")
  owner.client.setQueryData(communityKeys.bots(), { bots, observed: true, source: "network" })
  vi.useFakeTimers()
  return render(<CommunityTestProvider client={owner.client} registry={owner.registry}><Chat people={people} /></CommunityTestProvider>)
}

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => {
  fetchScreen.mockReset()
  fetchScreen.mockImplementation(async (input) => reply({ state: "live", screen: `\u001b[31m${String(input).includes("ssh-2") ? "building" : "❯ working"}\u001b[0m` }))
  vi.stubGlobal("fetch", fetchScreen)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it("offers a terminal only where one of my SSH bots is", async () => {
  expect((await chat([members[0]!])).queryByText("terminal")).toBeNull()
})

it("shows the live screen of this chat, switches bots, and stops when closed", async () => {
  const view = await chat()
  expect(fetchScreen).not.toHaveBeenCalled()
  fireEvent.click(view.getByText("terminal"))
  await wait(50)
  expect(view.getByText("❯ working").style.color).toBe("rgb(248, 113, 113)")
  const [url, init] = fetchScreen.mock.calls[0]!
  expect(String(url)).toContain("/api/community/bots/ssh-1/terminal-preview")
  expect(JSON.parse(String(init?.body))).toEqual({ ownerUserId: "terminal-owner", channelId: "ch-1" })
  expect(view.queryByRole("button", { name: "Coder" })).toBeNull()

  await wait(1_050)
  expect(fetchScreen).toHaveBeenCalledTimes(2)
  fireEvent.click(view.getByRole("button", { name: "Builder" }))
  await wait(50)
  expect(view.getByText("building")).toBeTruthy()

  fireEvent.click(view.getByText("terminal"))
  const asked = fetchScreen.mock.calls.length
  await wait(5_000)
  expect(fetchScreen).toHaveBeenCalledTimes(asked)
  expect(view.queryByText("building")).toBeNull()
})

it("replaces the screen with the reason when it can no longer be read, and recovers", async () => {
  const view = await chat([members[1]!])
  fireEvent.click(view.getByText("terminal"))
  await wait(50)
  fetchScreen.mockResolvedValueOnce(reply({
    contractVersion: COMMUNITY_CONTRACT_VERSION, error: { code: "temporarily_unavailable", message: "This machine is offline.", retryable: true },
  }, 503))
  await wait(1_050)
  expect(view.queryByText("❯ working")).toBeNull()
  expect(view.getByRole("status").textContent).toBe("Remote's computer is offline.")
  await wait(5_100)
  expect(view.getByText("❯ working")).toBeTruthy()
  fetchScreen.mockResolvedValueOnce(reply({ state: "idle" }))
  await wait(1_050)
  expect(view.getByRole("status").textContent).toContain("Send Remote a message")
})

it("follows the end of the screen until the reader scrolls up", async () => {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(500)
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100)
  let line = 0
  fetchScreen.mockImplementation(async () => reply({ state: "live", screen: `line ${line += 1}` }))
  const view = await chat([members[1]!])
  fireEvent.click(view.getByText("terminal"))
  await wait(50)
  let viewport: HTMLElement = view.getByTestId(tid.terminalScreen)
  while (viewport.scrollTop === 0 && viewport.parentElement) viewport = viewport.parentElement
  expect(viewport.scrollTop).toBe(500)

  viewport.scrollTop = 120
  fireEvent.scroll(viewport)
  await wait(1_050)
  expect(view.getByText("line 2")).toBeTruthy()
  expect(viewport.scrollTop).toBe(120)
  viewport.scrollTop = 400
  fireEvent.scroll(viewport)
  await wait(1_050)
  expect(viewport.scrollTop).toBe(500)
})
