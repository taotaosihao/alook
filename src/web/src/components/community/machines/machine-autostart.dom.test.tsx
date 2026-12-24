import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, waitFor } from "@/test/react-dom-harness"
import type { DaemonAutostartStatus } from "@alook/shared"
import { MachineAutostart } from "./machine-autostart"

const native = vi.hoisted(() => ({ read: vi.fn(), change: vi.fn() }))
vi.mock("@/lib/community/desktop-daemon-autostart", () => ({ getDesktopDaemonAutostart: native.read, changeDesktopDaemonAutostart: native.change }))
const machineId = "cm_ui_startup_1234"
const base: DaemonAutostartStatus = { machineId, supported: true, provider: "launchd", installed: false, enabled: false, running: true, issue: null }
function view() { return render(<MachineAutostart machineId={machineId} ownerUserId="owner" name="My Mac" />) }

beforeEach(() => { native.read.mockReset().mockResolvedValue(base); native.change.mockReset() })

describe("Alook startup management", () => {
  it("targets the remote Linux service when toggling startup", async () => {
    native.read.mockResolvedValue({ ...base, provider: "systemd", installed: true, enabled: true })
    native.change.mockResolvedValue({ ...base, provider: "systemd", installed: true })
    const screen = render(<MachineAutostart remote machineId={machineId} ownerUserId="owner" name="Linux" />)
    fireEvent.click(screen.getByRole("button", { name: "Startup" }))
    fireEvent.click(await screen.findByRole("switch", { name: "Start Alook with the user service" }))
    expect(native.read).toHaveBeenCalledWith(machineId, "owner", true)
    expect(native.change).toHaveBeenCalledWith(machineId, "owner", "disable", true)
    await screen.findByText("Startup is installed and turned off.")
  })
  it("installs, switches and uninstalls through the same local machine", async () => {
    const screen = view()
    expect(native.read).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Startup" }))
    fireEvent.click(await screen.findByRole("button", { name: "Install startup" }))
    expect(native.change).toHaveBeenCalledWith(machineId, "owner", "install", false)
  })
  it("shows confirmed state after every operation and keeps current connection separate", async () => {
    native.change.mockImplementation(async (_id: string, _owner: string, action: string) => ({ ...base, installed: action !== "uninstall", enabled: action === "install" || action === "enable" }))
    const screen = view(); fireEvent.click(screen.getByRole("button", { name: "Startup" }))
    fireEvent.click(await screen.findByRole("button", { name: "Install startup" }))
    const toggle = await screen.findByRole("switch", { name: "Start Alook at sign-in" })
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"))
    fireEvent.click(toggle)
    await waitFor(() => expect(screen.getByText("Startup is installed and turned off.")).toBeTruthy())
    fireEvent.click(toggle)
    await waitFor(() => expect(screen.getByText("Startup is enabled.")).toBeTruthy())
    fireEvent.click(screen.getByRole("button", { name: "Uninstall startup" }))
    await screen.findByRole("button", { name: "Install startup" })
    expect(native.change.mock.calls.map(call => call[2])).toEqual(["install", "disable", "enable", "uninstall"])
    expect(screen.getByText("Changes apply to future sign-ins. Current connections continue.")).toBeTruthy()
  })
  it("reads back partial failure instead of displaying a successful switch", async () => {
    native.change.mockRejectedValue(new Error("Registration unavailable"))
    native.read.mockResolvedValueOnce(base).mockResolvedValue({ ...base, installed: true, enabled: false, issue: "Startup is not registered. Reinstall startup." })
    const screen = view(); fireEvent.click(screen.getByRole("button", { name: "Startup" }))
    fireEvent.click(await screen.findByRole("button", { name: "Install startup" }))
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Registration unavailable")
    const toggle = await screen.findByRole("switch", { name: "Start Alook at sign-in" })
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    expect(screen.getByRole("button", { name: "Repair startup" })).toBeTruthy()
  })
  it("keeps unsupported and load errors visible with refresh", async () => {
    native.read.mockRejectedValueOnce(new Error("Update Alook to manage startup on this computer.")).mockResolvedValue({ ...base, supported: false, provider: null, issue: "Alook startup is available on macOS and Linux" })
    const screen = view(); fireEvent.click(screen.getByRole("button", { name: "Startup" }))
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Update Alook to manage startup on this computer.")
    fireEvent.click(screen.getByRole("button", { name: "Refresh status" }))
    await screen.findByText("Startup isn't available on this platform.")
    expect(screen.queryByRole("button", { name: "Install startup" })).toBeNull()
    expect(screen.queryByRole("switch")).toBeNull()
  })
  it("retires late results when the account changes", async () => {
    let release!: (status: DaemonAutostartStatus) => void
    native.read.mockReturnValueOnce(new Promise(resolve => { release = resolve })).mockResolvedValue({ ...base, installed: true, enabled: false })
    const screen = view(); fireEvent.click(screen.getByRole("button", { name: "Startup" }))
    await waitFor(() => expect(native.read).toHaveBeenCalledWith(machineId, "owner", false))
    screen.rerender(<MachineAutostart machineId={machineId} ownerUserId="next-owner" name="My Mac" />)
    await screen.findByText("Startup is installed and turned off.")
    await act(async () => release({ ...base, installed: true, enabled: true }))
    expect(screen.queryByText("Startup is enabled.")).toBeNull()
    expect(native.read).toHaveBeenLastCalledWith(machineId, "next-owner", false)
  })

})
