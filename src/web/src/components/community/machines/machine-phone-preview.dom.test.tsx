import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION } from "@alook/shared/community-contract"
import { SESSION_ACCOUNT_HEADER } from "@/lib/session-account"
import { act, fireEvent, render } from "@/test/react-dom-harness"
import { CommunityTestProvider } from "@/test/community-owner-fixture"
import { createCommunityQueryOwner } from "@/test/community-query-owner"
import type { MachineSummary } from "@/hooks/community/use-machines"
import { MachineCard } from "./machine-card"

const phone: MachineSummary = {
  id: "phone",
  displayName: "Android phone",
  hostname: "android",
  platform: "android",
  arch: "arm64",
  osRelease: "15",
  daemonVersion: "1",
  status: "online",
  createdAt: "2026-12-22T00:00:00Z",
  updatedAt: "2026-12-22T00:00:00Z",
}
const jpeg = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABwb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCfgCvQOf/Z"
const frame = { available: true, jpeg }
const fetchFrame = vi.fn<typeof fetch>()

function response(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { [COMMUNITY_CONTRACT_HEADER]: String(COMMUNITY_CONTRACT_VERSION) } })
}

function deferredFrame() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>(done => { resolve = done })
  return { promise, resolve }
}

function phoneCard(owner: Awaited<ReturnType<typeof createCommunityQueryOwner>>, machine = phone, accountId = owner.registry.accountId ?? undefined) {
  return (
    <CommunityTestProvider client={owner.client} registry={owner.registry}>
      <MachineCard machine={machine} phonePreviewOwnerId={accountId} onDelete={vi.fn()} onReconnect={vi.fn()} />
    </CommunityTestProvider>
  )
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

describe("Android machine phone preview", () => {
  let visibility: DocumentVisibilityState

  beforeEach(() => {
    visibility = "visible"
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility)
    fetchFrame.mockReset()
    vi.stubGlobal("fetch", fetchFrame)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function changeVisibility(next: DocumentVisibilityState) {
    visibility = next
    act(() => document.dispatchEvent(new Event("visibilitychange")))
  }

  it("starts on demand, polls sequentially for this account, and drops late frames after Stop", async () => {
    const owner = await createCommunityQueryOwner("phone-owner")
    const first = deferredFrame()
    const late = deferredFrame()
    fetchFrame.mockReturnValueOnce(first.promise).mockReturnValueOnce(late.promise)
    vi.useFakeTimers()
    const view = render(phoneCard(owner))
    expect(fetchFrame).not.toHaveBeenCalled()

    await act(async () => fireEvent.click(view.getByRole("button", { name: "View phone screen" })))
    expect(view.getByRole("button", { name: "Hide phone screen" })).toHaveAttribute("aria-expanded", "true")
    expect(fetchFrame).toHaveBeenCalledTimes(1)
    const [url, request] = fetchFrame.mock.calls[0]!
    expect(url).toBe("/api/community/machines/phone/phone-preview")
    expect(request).toMatchObject({ method: "POST", credentials: "include", cache: "no-store" })
    expect(new Headers(request?.headers).get(SESSION_ACCOUNT_HEADER)).toBe("phone-owner")
    expect(request?.body).toBe(JSON.stringify({ ownerUserId: "phone-owner", action: "frame" }))

    await advance(3_000)
    expect(fetchFrame).toHaveBeenCalledTimes(1)
    await act(async () => first.resolve(response(frame)))
    expect(view.getByRole("img", { name: "Android phone phone screen" })).toHaveAttribute("src", `data:image/jpeg;base64,${jpeg}`)
    await advance(999)
    expect(fetchFrame).toHaveBeenCalledTimes(1)
    await advance(1)
    expect(fetchFrame).toHaveBeenCalledTimes(2)

    fireEvent.click(view.getByRole("button", { name: "Hide phone screen" }))
    expect(fetchFrame.mock.calls[1]?.[1]?.signal?.aborted).toBe(true)
    expect(view.queryByRole("img")).toBeNull()
    await act(async () => late.resolve(response(frame)))
    await advance(3_000)
    expect(view.queryByRole("img")).toBeNull()
    expect(fetchFrame).toHaveBeenCalledTimes(2)
  })

  it("pauses a hidden tab, clears its image, and waits for the cancelled request before resuming", async () => {
    const owner = await createCommunityQueryOwner()
    const late = deferredFrame()
    fetchFrame.mockResolvedValueOnce(response(frame)).mockReturnValueOnce(late.promise).mockResolvedValueOnce(response(frame))
    vi.useFakeTimers()
    changeVisibility("hidden")
    const view = render(phoneCard(owner))
    await act(async () => fireEvent.click(view.getByRole("button", { name: "View phone screen" })))
    await advance(3_000)
    expect(fetchFrame).not.toHaveBeenCalled()

    changeVisibility("visible")
    await advance(1_000)
    expect(view.getByRole("img")).toBeVisible()
    expect(fetchFrame).toHaveBeenCalledTimes(2)
    changeVisibility("hidden")
    expect(fetchFrame.mock.calls[1]?.[1]?.signal?.aborted).toBe(true)
    expect(view.queryByRole("img")).toBeNull()
    await advance(3_000)
    changeVisibility("visible")
    expect(fetchFrame).toHaveBeenCalledTimes(2)
    await act(async () => late.resolve(response(frame)))
    expect(view.queryByRole("img")).toBeNull()
    await advance(1_000)
    expect(fetchFrame).toHaveBeenCalledTimes(3)
    expect(view.getByRole("img")).toBeVisible()
  })

  it.each([
    { name: "the phone stops sharing", body: { available: false }, status: 200, message: "Turn on Phone control and screen sharing in Alook on your phone, then try again." },
    { name: "an off response includes a frame", body: { available: false, jpeg }, status: 200, message: "Couldn’t load the phone screen. Try again." },
    { name: "a sharing response omits the frame", body: { available: true }, status: 200, message: "Couldn’t load the phone screen. Try again." },
    { name: "a frame is malformed", body: { available: true, jpeg: "data:image/svg+xml;base64,aW52YWxpZA==" }, status: 200, message: "Couldn’t load the phone screen. Try again." },
    { name: "the request fails", body: { error: "MACHINE_OFFLINE" }, status: 503, message: "Couldn’t load the phone screen. Try again." },
  ])("clears the previous frame and stops when $name", async ({ body, status, message }) => {
    const owner = await createCommunityQueryOwner()
    fetchFrame.mockResolvedValueOnce(response(frame)).mockResolvedValueOnce(response(body, status))
    vi.useFakeTimers()
    const view = render(phoneCard(owner))
    await act(async () => fireEvent.click(view.getByRole("button", { name: "View phone screen" })))
    expect(view.getByRole("img")).toBeVisible()
    await advance(1_000)
    expect(view.queryByRole("img")).toBeNull()
    expect(view.getByRole("status")).toHaveTextContent(message)
    expect(view.getByRole("button", { name: "View phone screen" })).toHaveAttribute("aria-expanded", "false")
    await advance(3_000)
    expect(fetchFrame).toHaveBeenCalledTimes(2)
  })

  it("times out a hung frame and aborts its request", async () => {
    const owner = await createCommunityQueryOwner()
    const late = deferredFrame()
    fetchFrame.mockReturnValueOnce(late.promise)
    vi.useFakeTimers()
    const view = render(phoneCard(owner))
    await act(async () => fireEvent.click(view.getByRole("button", { name: "View phone screen" })))
    await advance(12_000)
    expect(view.getByRole("status")).toHaveTextContent("Couldn’t load the phone screen. Try again.")
    expect(fetchFrame.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    await act(async () => late.resolve(response(frame)))
    await advance(3_000)
    expect(view.queryByRole("img")).toBeNull()
    expect(fetchFrame).toHaveBeenCalledTimes(1)
  })

  it.each(["account change", "disconnect"] as const)("retires in-flight work on %s", async (event) => {
    const owner = await createCommunityQueryOwner("phone-owner")
    const nextOwner = await createCommunityQueryOwner("next-owner")
    const late = deferredFrame()
    fetchFrame.mockReturnValueOnce(late.promise)
    vi.useFakeTimers()
    const view = render(phoneCard(owner))
    await act(async () => fireEvent.click(view.getByRole("button", { name: "View phone screen" })))
    view.rerender(event === "account change" ? phoneCard(nextOwner) : phoneCard(owner, { ...phone, status: "offline" }))
    expect(fetchFrame.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    if (event === "account change") expect(view.getByRole("button", { name: "View phone screen" })).toBeVisible()
    else expect(view.queryByRole("button", { name: /phone screen/i })).toBeNull()
    await act(async () => late.resolve(response(frame)))
    await advance(3_000)
    expect(view.queryByRole("img")).toBeNull()
    expect(fetchFrame).toHaveBeenCalledTimes(1)
  })

  it("shows the last steps, keeps asking while there is a reason for no picture, and hands the screen over and back", async () => {
    const owner = await createCommunityQueryOwner("phone-owner")
    const steps = [{ text: "Open “Maps”", state: "done" }, { text: "Press “Send”", state: "asking" }]
    const replies: Record<string, unknown[]> = {
      frame: [{ ...frame, handoff: "takeover", steps }, { available: false, notice: "manual", handoff: "give_back", steps }],
      takeover: [{ available: false, notice: "manual", handoff: "give_back" }],
      give_back: [{ available: false, notice: "locked", handoff: "give_back" }],
    }
    const asked: string[] = []
    fetchFrame.mockImplementation(async (_url, request) => {
      const { action } = JSON.parse(String(request?.body)) as { action: string }
      asked.push(action)
      const left = replies[action]!
      return response(left.length > 1 ? left.shift() : left[0])
    })
    vi.useFakeTimers()
    const view = render(phoneCard(owner))
    expect(view.queryByRole("button", { name: "Take over" })).toBeNull()
    await act(async () => fireEvent.click(view.getByRole("button", { name: "View phone screen" })))
    expect(view.getByRole("img")).toBeVisible()
    expect(view.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Open “Maps”", "Waiting for you on the phone: Press “Send”"])

    await act(async () => fireEvent.click(view.getByRole("button", { name: "Take over" })))
    expect(view.getByRole("button", { name: "Give back to the bot" })).toBeEnabled()
    await advance(1_000)
    expect(view.queryByRole("img")).toBeNull()
    expect(view.getByText("You took over. The app is on the phone’s main screen and the bot is paused.")).toBeVisible()
    await advance(1_000)
    expect(asked).toEqual(["frame", "takeover", "frame", "frame"])

    await act(async () => fireEvent.click(view.getByRole("button", { name: "Give back to the bot" })))
    expect(view.getByText("The phone is locked, so the bot can’t use the virtual display now.")).toBeVisible()
  })

  it("can take over even when the picture is not shared", async () => {
    const owner = await createCommunityQueryOwner("phone-owner")
    fetchFrame.mockResolvedValueOnce(response({ available: false, handoff: "takeover" })).mockResolvedValueOnce(response({ error: "offline" }, 502))
    const view = render(phoneCard(owner))
    await act(async () => fireEvent.click(view.getByRole("button", { name: "View phone screen" })))
    expect(view.getByRole("status")).toHaveTextContent("Turn on Phone control and screen sharing")
    await act(async () => fireEvent.click(view.getByRole("button", { name: "Take over" })))
    expect(view.getByRole("status")).toHaveTextContent("That didn’t work.")
  })
})
