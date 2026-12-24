import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@/test/react-dom-harness"
import MeMachinesPage from "./me-machines-route"

const state = vi.hoisted(() => ({ search: "", phone: false, push: vi.fn(), replace: vi.fn(), open: vi.fn() }))
vi.mock("@/contexts/community/module-route", () => {
  const router = { push: state.push, replace: state.replace }
  return {
    useCommunityModuleLocation: () => ({ router, searchParams: new URLSearchParams(state.search), routeCommitted: true }),
    useCommunityRouter: () => router,
  }
})
vi.mock("@/hooks/community/community-origin", () => ({ useCommunityMutationOrigin: () => ({ registry: { accountId: "owner" } }) }))
vi.mock("@/lib/community/phone-tools", () => ({ usePhoneTools: () => state.phone, openPhoneTool: state.open }))
vi.mock("@/stores/community", () => ({ useUiHandlers: () => ({}) }))
vi.mock("./machine-list", () => ({ MachineList: () => <p>Machine list</p> }))
vi.mock("./device-files", () => ({ DeviceFiles: () => <p>Web file transfer</p> }))
vi.mock("./workbench-pages", () => ({ WorkbenchPages: () => <p>Pins</p> }))

describe("Machines route", () => {
  beforeEach(() => {
    state.search = ""
    state.phone = false
    vi.clearAllMocks()
  })

  it.each([
    ["tasks", "/c/me/schedule?tab=tasks"],
    ["workbench", "/c/me/machines"],
    ["settings", "/c/me/machines"],
    ["preview", "/c/me/machines"],
    ["startup", "/c/me/machines"],
  ])("redirects a saved link to the former %s page", (tool, target) => {
    state.search = `tool=${tool}`
    render(<MeMachinesPage />)
    expect(state.replace).toHaveBeenCalledExactlyOnceWith(target)
  })

  it("leaves unrelated parameters alone", () => {
    state.search = "reconnect=machine"
    render(<MeMachinesPage />)
    expect(state.replace).not.toHaveBeenCalled()
  })

  it("uses the web inbox on a computer and the phone's own inbox on the phone", async () => {
    state.search = "tool=files"
    const view = render(<MeMachinesPage />)
    expect(await screen.findByText("Web file transfer")).toBeVisible()
    view.unmount()
    state.phone = true
    render(<MeMachinesPage />)
    expect(screen.queryByText("Web file transfer")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Open file transfer" }))
    expect(state.open).toHaveBeenCalledExactlyOnceWith("files")
  })
})
