import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render } from "@/test/react-dom-harness"
import { MachineTools, ToolsMenu } from "./tools-menu"

const { push, open } = vi.hoisted(() => ({ push: vi.fn(), open: vi.fn() }))
vi.mock("@/contexts/community/module-route", () => ({ useCommunityRouter: () => ({ push }) }))
vi.mock("@/lib/community/phone-tools", () => ({ openPhoneTool: open }))

describe("Main phone tools", () => {
  beforeEach(() => {
    push.mockReset()
    open.mockReset()
  })

  it("only opens a fixed phone action after a tap and keeps shared tasks inside the shell", () => {
    const view = render(<ToolsMenu section="workbench" phone />)
    expect(open).not.toHaveBeenCalled()
    fireEvent.click(view.getByRole("button", { name: /Linux desktop/ }))
    expect(open).toHaveBeenCalledWith("desktop")
    fireEvent.click(view.getByRole("link", { name: /Tasks & reminders/ }))
    expect(push).toHaveBeenCalledWith("/c/me/machines?tool=tasks")
    expect(open).toHaveBeenCalledTimes(1)
    view.rerender(<ToolsMenu section="settings" phone />)
    fireEvent.click(view.getByRole("button", { name: /Device permissions/ }))
    expect(open).toHaveBeenLastCalledWith("permissions")
    view.rerender(<MachineTools phone />)
    fireEvent.click(view.getByRole("button", { name: "Phone control" }))
    expect(open).toHaveBeenLastCalledWith("control")
    fireEvent.click(view.getByRole("button", { name: "File transfer" }))
    expect(push).toHaveBeenLastCalledWith("/c/me/machines?tool=files")
  })

  it("explains phone-only destinations on Web without calling the native bridge", () => {
    const view = render(<ToolsMenu section="workbench" phone={false} />)
    const button = view.getByRole("button", { name: /Automation rules/ })
    fireEvent.click(button)
    expect(button).toHaveAttribute("aria-expanded", "true")
    expect(button).toHaveTextContent("On Android")
    expect(open).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
  })
})
