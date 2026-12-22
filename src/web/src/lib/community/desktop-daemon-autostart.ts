import { DaemonAutostartStatusSchema, isDesktop, isTauri, tauriInvoke, type DaemonAutostartAction, type DaemonAutostartStatus } from "@alook/shared"
import { isOutdatedNativeError } from "./native-error"

async function requestStartup(machineId: string, ownerUserId: string, action?: DaemonAutostartAction): Promise<DaemonAutostartStatus> {
  if (!isTauri() || !isDesktop()) throw new Error("Open Alook on this computer to manage startup.")
  let raw: unknown
  try {
    raw = await tauriInvoke(action ? "daemon_autostart_change" : "daemon_autostart_status", { machineId, ownerUserId, ...(action ? { action } : {}) })
  } catch (error) {
    if (isOutdatedNativeError(error) || /unknown command.*autostart/i.test(error instanceof Error ? error.message : String(error))) throw new Error("Update Alook to manage startup on this computer.")
    throw error
  }
  const parsed = DaemonAutostartStatusSchema.safeParse(raw)
  if (!parsed.success || parsed.data.machineId !== machineId || (parsed.data.enabled && !parsed.data.installed)) {
    throw new Error("Alook returned an invalid startup status. Update Alook and try again.")
  }
  return parsed.data
}

export const getDesktopDaemonAutostart = (machineId: string, ownerUserId: string) => requestStartup(machineId, ownerUserId)
export const changeDesktopDaemonAutostart = (machineId: string, ownerUserId: string, action: DaemonAutostartAction) => requestStartup(machineId, ownerUserId, action)
