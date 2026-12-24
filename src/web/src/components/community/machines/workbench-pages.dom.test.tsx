import { afterEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, within } from "@/test/react-dom-harness"
import { bindAccountLocalStorageOwner, clearAccountLocalStorage, workbenchPagePinsStorageKey } from "@/lib/community/account-local-storage"
import { WorkbenchPages } from "./workbench-pages"

const ownerUserId = "user-1"
const storageKey = workbenchPagePinsStorageKey(ownerUserId)
const pageUrl = "https://page.alook.ai/p/sprint-board?view=compact#today"

function fillPinForm(title: string, url: string) {
  fireEvent.click(screen.getByRole("button", { name: "Pin Page" }))
  const dialog = within(screen.getByRole("dialog", { name: "Pin Page" }))
  fireEvent.change(dialog.getByLabelText("Name"), { target: { value: title } })
  fireEvent.change(dialog.getByLabelText("Page link"), { target: { value: url } })
  return dialog
}

function pinPage(title: string, url: string) {
  fireEvent.click(fillPinForm(title, url).getByRole("button", { name: "Pin Page" }))
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe("Workbench pinned Pages", () => {
  it("keeps Page links isolated from the app and persists pinning and unpinning across mounts", () => {
    const first = render(<WorkbenchPages ownerUserId={ownerUserId} />)
    pinPage("  Sprint board  ", pageUrl)
    first.unmount()

    const second = render(<WorkbenchPages ownerUserId={ownerUserId} />)
    const link = screen.getByRole("link", { name: /Sprint board/ })
    expect(link).toHaveAttribute("href", pageUrl)
    expect(link).toHaveAttribute("target", "_blank")
    expect(link).toHaveAttribute("rel", "noopener noreferrer")
    expect(link).toHaveTextContent("page.alook.ai")
    fireEvent.click(screen.getByRole("button", { name: "Unpin Sprint board" }))
    expect(screen.queryByRole("link")).toBeNull()
    second.unmount()

    render(<WorkbenchPages ownerUserId={ownerUserId} />)
    expect(screen.queryByRole("link")).toBeNull()
    expect(screen.getByText("Pin a Page share link to keep it handy.")).toBeVisible()
  })

  it("updates a duplicate URL and keeps saved pins and open drafts scoped to the signed-in owner", () => {
    const view = render(<WorkbenchPages ownerUserId={ownerUserId} />)
    pinPage("Sprint board", pageUrl)
    pinPage("Team board", "https://PAGE.ALOOK.AI:443/p/sprint-board?view=compact#today")
    expect(screen.getAllByRole("link")).toHaveLength(1)
    expect(screen.getByRole("link", { name: /Team board/ })).toHaveAttribute("href", pageUrl)
    fillPinForm("Draft Page", "https://page.alook.ai/p/draft")

    view.rerender(<WorkbenchPages ownerUserId="user-2" />)
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.queryByRole("link")).toBeNull()
    pinPage("Another board", "https://page.alook.ai/p/another-board")

    view.rerender(<WorkbenchPages ownerUserId={ownerUserId} />)
    expect(screen.getAllByRole("link")).toHaveLength(1)
    expect(screen.getByRole("link", { name: /Team board/ })).toBeVisible()
    fireEvent.click(screen.getByRole("button", { name: "Pin Page" }))
    expect(screen.getByLabelText("Name")).toHaveValue("")
  })

  it.each([
    ["on sign-out", () => clearAccountLocalStorage(ownerUserId)],
    ["on account switch", () => bindAccountLocalStorageOwner("user-2")],
  ])("removes saved pins and refreshes the mounted list %s", (_name, reset) => {
    bindAccountLocalStorageOwner(ownerUserId)
    window.localStorage.setItem("alook-text-scale", "large")
    render(<WorkbenchPages ownerUserId={ownerUserId} />)
    pinPage("Sprint board", pageUrl)
    expect(screen.getByRole("link", { name: /Sprint board/ })).toBeVisible()

    act(reset)

    expect(window.localStorage.getItem(storageKey)).toBeNull()
    expect(screen.queryByRole("link")).toBeNull()
    expect(window.localStorage.getItem("alook-text-scale")).toBe("large")
  })

  it.each([
    "http://page.alook.ai/p/insecure",
    "//page.alook.ai/p/relative",
    "javascript:void(0)",
    "https://user:pass@page.alook.ai/p/credentialed",
    "https://alook.ai/c/preview",
  ])("rejects an unsupported link before saving %s", (url) => {
    render(<WorkbenchPages ownerUserId={ownerUserId} />)
    const dialog = fillPinForm("Unsupported Page", url)
    fireEvent.click(dialog.getByRole("button", { name: "Pin Page" }))
    expect(dialog.getByRole("alert")).toHaveTextContent("Enter a valid HTTPS Page share link.")
    expect(dialog.getByLabelText("Page link")).toBeInvalid()
    expect(window.localStorage.getItem(storageKey)).toBeNull()
  })

  it("omits unsafe saved links and opens a valid Page through the installed shell’s opener", () => {
    const openUrl = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal("__TAURI__", { opener: { openUrl } })
    window.localStorage.setItem(storageKey, JSON.stringify([
      { title: "Malformed", url: 5 },
      { title: "Invalid scheme", url: "javascript:void(0)" },
      { title: "Attachment preview", url: "https://alook.ai/c/preview" },
      { title: "Sprint board", url: pageUrl },
    ]))
    render(<WorkbenchPages ownerUserId={ownerUserId} />)
    const [link] = screen.getAllByRole("link")
    expect(screen.getAllByRole("link")).toHaveLength(1)
    expect(link).toHaveAccessibleName(/Sprint board/)
    expect(fireEvent.click(link)).toBe(false)
    expect(openUrl).toHaveBeenCalledExactlyOnceWith(pageUrl)
  })

  it("keeps the draft retryable after a failed write and merges the latest saved pins", () => {
    render(<WorkbenchPages ownerUserId={ownerUserId} />)
    const dialog = fillPinForm("Sprint board", pageUrl)
    window.localStorage.setItem(storageKey, JSON.stringify([
      { title: "Other tab", url: "https://page.alook.ai/p/other-tab" },
    ]))
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new DOMException("Full", "QuotaExceededError") })
    fireEvent.click(dialog.getByRole("button", { name: "Pin Page" }))
    expect(dialog.getByRole("alert")).toHaveTextContent("Couldn't save this Page.")
    expect(dialog.getByLabelText("Page link")).toHaveValue(pageUrl)
    expect(window.localStorage.getItem(storageKey)).not.toContain(pageUrl)

    fireEvent.click(dialog.getByRole("button", { name: "Pin Page" }))
    expect(screen.getByRole("link", { name: /Other tab/ })).toBeVisible()
    expect(screen.getByRole("link", { name: /Sprint board/ })).toBeVisible()
  })
})
