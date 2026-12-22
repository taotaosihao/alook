import { beforeEach, describe, expect, it, vi } from "vitest"
import { getDesktopDaemonAutostart, changeDesktopDaemonAutostart } from "./desktop-daemon-autostart"

const native = vi.hoisted(() => ({ available: true, invoke: vi.fn() }))
vi.mock("@alook/shared", async importOriginal => ({ ...await importOriginal<typeof import("@alook/shared")>(), isTauri: () => native.available, isDesktop: () => native.available, tauriInvoke: native.invoke }))
const status = { machineId: "machine", supported: true, provider: "launchd", installed: true, enabled: true, running: true, issue: null }
beforeEach(() => { native.available = true; native.invoke.mockReset().mockResolvedValue(status) })
describe("desktop startup boundary", () => {
  it("passes only the selected machine, owner and fixed action", async () => {
    await expect(getDesktopDaemonAutostart("machine", "owner")).resolves.toEqual(status)
    expect(native.invoke).toHaveBeenLastCalledWith("daemon_autostart_status", { machineId: "machine", ownerUserId: "owner" })
    await changeDesktopDaemonAutostart("machine", "owner", "disable")
    expect(native.invoke).toHaveBeenLastCalledWith("daemon_autostart_change", { machineId: "machine", ownerUserId: "owner", action: "disable" })
  })
  it("rejects browser and outdated native entrypoints", async () => {
    native.available = false
    await expect(getDesktopDaemonAutostart("machine", "owner")).rejects.toThrow("Open Alook")
    expect(native.invoke).not.toHaveBeenCalled()
    native.available = true
    native.invoke.mockRejectedValue(new Error("unknown command daemon_autostart_status"))
    await expect(getDesktopDaemonAutostart("machine", "owner")).rejects.toThrow("Update Alook")
  })
  it.each([{}, { ...status, machineId: "another" }, { ...status, installed: false }])("rejects invalid or mismatched native status", async value => {
    native.invoke.mockResolvedValue(value)
    await expect(getDesktopDaemonAutostart("machine", "owner")).rejects.toThrow("invalid startup status")
  })
})
