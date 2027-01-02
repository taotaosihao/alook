import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render } from "@/test/react-dom-harness"
import { MachineTools, PhoneSettingsSection } from "./tools-menu"

const { push, open, toastError } = vi.hoisted(() => ({ push: vi.fn(), open: vi.fn(), toastError: vi.fn() }))
vi.mock("@/contexts/community/module-route", () => ({ useCommunityRouter: () => ({ push }) }))
vi.mock("@/lib/community/phone-tools", () => ({ openPhoneTool: open }))
vi.mock("sonner", () => ({ toast: { error: toastError } }))

describe("Machine tools & Phone settings section", () => {
  beforeEach(() => {
    push.mockReset()
    open.mockReset()
    toastError.mockReset()
  })

  it.each([
    [/Device & permissions/, "permissions"],
    [/Phone control/, "control"],
    [/Quick chat/, "quick"],
    [/Phone rules/, "rules"],
    [/Local Linux & Daemon/, "runtime"],
    [/App updates/, "updates"],
  ])("opens %s in the phone app from PhoneSettingsSection only after a tap", (name, tool) => {
    const view = render(<PhoneSettingsSection />)
    expect(view.queryByRole("button", { name: /Phone settings/ })).toBeNull()
    expect(open).not.toHaveBeenCalled()
    fireEvent.click(view.getByRole("button", { name }))
    expect(open).toHaveBeenCalledExactlyOnceWith(tool)
    expect(push).not.toHaveBeenCalled()
  })

  it("keeps Machines focused on files and pinned pages on both web and phone", () => {
    const webView = render(<MachineTools phone={false} />)
    expect(webView.getAllByRole("button").map((button) => button.textContent)).toEqual(["File transfer", "Pinned pages"])
    fireEvent.click(webView.getByRole("button", { name: "File transfer" }))
    expect(push).toHaveBeenLastCalledWith("/c/me/machines?tool=files")
    fireEvent.click(webView.getByRole("button", { name: "Pinned pages" }))
    expect(push).toHaveBeenLastCalledWith("/c/me/machines?tool=pages")
    expect(open).not.toHaveBeenCalled()
    webView.unmount()

    const phoneView = render(<MachineTools phone />)
    expect(phoneView.getAllByRole("button").map((button) => button.textContent)).toEqual(["File transfer", "Pinned pages"])
    fireEvent.click(phoneView.getByRole("button", { name: "File transfer" }))
    expect(open).toHaveBeenCalledExactlyOnceWith("files")
  })

  it("explains when the phone app cannot be reached", () => {
    open.mockImplementation(() => { throw new Error("no bridge") })
    const view = render(<PhoneSettingsSection />)
    fireEvent.click(view.getByRole("button", { name: /Phone rules/ }))
    expect(toastError).toHaveBeenCalledOnce()
  })
})
