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

const open = (screen: ReturnType<typeof view>) => fireEvent.click(screen.getByRole("button", { name: "Start with computer" }))
const name = { name: "Start with computer" }

describe("Start with computer", () => {
  it("targets the remote Linux service when switched off", async () => {
    native.read.mockResolvedValue({ ...base, provider: "systemd", installed: true, enabled: true })
    native.change.mockResolvedValue({ ...base, provider: "systemd", installed: true })
    const screen = render(<MachineAutostart remote machineId={machineId} ownerUserId="owner" name="Linux" />)
    expect(native.read).not.toHaveBeenCalled()
    open(screen)
    const toggle = await screen.findByRole("switch", name)
    expect(toggle).toBeChecked()
    fireEvent.click(toggle)
    expect(native.read).toHaveBeenCalledWith(machineId, "owner", true)
    expect(native.change).toHaveBeenCalledWith(machineId, "owner", "disable", true)
    await waitFor(() => expect(toggle).not.toBeChecked())
  })
  it("uses one switch, installing only the first time it is turned on", async () => {
    native.change.mockImplementation(async (_id: string, _owner: string, action: string) => ({ ...base, installed: true, enabled: action !== "disable" }))
    const screen = view(); open(screen)
    const toggle = await screen.findByRole("switch", name)
    for (const checked of [true, false, true]) {
      fireEvent.click(toggle)
      await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe(String(checked)))
      await waitFor(() => expect(toggle).not.toHaveAttribute("data-disabled"))
    }
    expect(native.change.mock.calls.map(call => call[2])).toEqual(["install", "disable", "enable"])
    expect(screen.queryByRole("button", { name: /install|repair/i })).toBeNull()
  })
  it("reads back partial failure and offers a repair", async () => {
    native.change.mockRejectedValue(new Error("Registration unavailable"))
    native.read.mockResolvedValueOnce(base).mockResolvedValue({ ...base, installed: true, enabled: false, issue: "Startup is not registered. Reinstall startup." })
    const screen = view(); open(screen)
    fireEvent.click(await screen.findByRole("switch", name))
    expect(await screen.findByRole("alert")).toHaveTextContent("Registration unavailable")
    const repair = await screen.findByRole("button", { name: "Repair" })
    expect(screen.getByRole("switch", name)).not.toBeChecked()
    await waitFor(() => expect(repair).toBeEnabled())
    fireEvent.click(repair)
    expect(native.change).toHaveBeenLastCalledWith(machineId, "owner", "install", false)
  })
  it("lets a failed load be retried and explains an unsupported system", async () => {
    native.read.mockRejectedValueOnce(new Error("Update Alook on this computer.")).mockResolvedValue({ ...base, supported: false, provider: null, issue: "macOS and Linux only" })
    const screen = view(); open(screen)
    expect(await screen.findByRole("alert")).toHaveTextContent("Update Alook on this computer.")
    fireEvent.click(screen.getByRole("button", { name: "Try again" }))
    await screen.findByText(/doesn’t support starting Alook automatically/)
    expect(screen.queryByRole("switch")).toBeNull()
    expect(screen.queryByRole("alert")).toBeNull()
  })
  it("retires late results when the account changes", async () => {
    let release!: (status: DaemonAutostartStatus) => void
    native.read.mockReturnValueOnce(new Promise(resolve => { release = resolve })).mockResolvedValue({ ...base, installed: true, enabled: false })
    const screen = view(); open(screen)
    await waitFor(() => expect(native.read).toHaveBeenCalledWith(machineId, "owner", false))
    screen.rerender(<MachineAutostart machineId={machineId} ownerUserId="next-owner" name="My Mac" />)
    const toggle = await screen.findByRole("switch", name)
    await act(async () => release({ ...base, installed: true, enabled: true }))
    expect(toggle).not.toBeChecked()
    expect(native.read).toHaveBeenLastCalledWith(machineId, "next-owner", false)
  })
})
