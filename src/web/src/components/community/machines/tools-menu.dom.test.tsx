import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render } from "@/test/react-dom-harness"
import { MachineTools } from "./tools-menu"

const { push, open, toastError } = vi.hoisted(() => ({ push: vi.fn(), open: vi.fn(), toastError: vi.fn() }))
vi.mock("@/contexts/community/module-route", () => ({ useCommunityRouter: () => ({ push }) }))
vi.mock("@/lib/community/phone-tools", () => ({ openPhoneTool: open }))
vi.mock("sonner", () => ({ toast: { error: toastError } }))

describe("Machine tools", () => {
  beforeEach(() => {
    push.mockReset()
    open.mockReset()
    toastError.mockReset()
  })

  it.each([
    [/Call for me/, "call"],
    [/Phone control/, "control"],
    [/Linux on this phone/, "desktop"],
    [/Phone rules/, "rules"],
    [/Phone settings/, "settings"],
    ["File transfer", "files"],
  ])("opens %s in the phone app only after a tap", (name, tool) => {
    const view = render(<MachineTools phone />)
    expect(open).not.toHaveBeenCalled()
    fireEvent.click(view.getByRole("button", { name }))
    expect(open).toHaveBeenCalledExactlyOnceWith(tool)
    expect(push).not.toHaveBeenCalled()
  })

  it("offers only working actions on the web and says where the phone ones are", () => {
    const view = render(<MachineTools phone={false} />)
    expect(view.getAllByRole("button").map((button) => button.textContent)).toEqual(["File transfer", "Pinned pages"])
    fireEvent.click(view.getByRole("button", { name: "File transfer" }))
    expect(push).toHaveBeenLastCalledWith("/c/me/machines?tool=files")
    fireEvent.click(view.getByRole("button", { name: "Pinned pages" }))
    expect(push).toHaveBeenLastCalledWith("/c/me/machines?tool=pages")
    expect(view.getByText(/in the Alook app on your Android phone/)).toBeVisible()
    expect(open).not.toHaveBeenCalled()
  })

  it("explains when the phone app cannot be reached", () => {
    open.mockImplementation(() => { throw new Error("no bridge") })
    const view = render(<MachineTools phone />)
    fireEvent.click(view.getByRole("button", { name: /Phone rules/ }))
    expect(toastError).toHaveBeenCalledOnce()
  })
})
