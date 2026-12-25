import { DaemonAutostartStatusSchema, isDesktop, isTauri, tauriInvoke, type DaemonAutostartAction, type DaemonAutostartStatus } from "@alook/shared"
import { apiFetch } from "@/lib/api/client"
import { isOutdatedNativeError } from "./native-error"
import { translate } from "@/lib/i18n"

async function requestStartup(machineId: string, ownerUserId: string, action?: DaemonAutostartAction, remote = false): Promise<DaemonAutostartStatus> {
  if (!isTauri() || !isDesktop()) throw new Error(translate("people.machines.startupOpenAlook"))
  let raw: unknown
  try {
    raw = remote ? await apiFetch(`/api/community/machines/${encodeURIComponent(machineId)}/autostart`, {
      method: "POST",
      authenticationAccount: ownerUserId,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ownerUserId, action: action ?? "status" }),
    }) : await tauriInvoke(action ? "daemon_autostart_change" : "daemon_autostart_status", { machineId, ownerUserId, ...(action ? { action } : {}) })
  } catch (error) {
    if (isOutdatedNativeError(error) || /unknown command.*autostart/i.test(error instanceof Error ? error.message : String(error))) throw new Error(translate("people.machines.startupUpdateAlook"))
    throw error
  }
  const parsed = DaemonAutostartStatusSchema.safeParse(raw)
  if (!parsed.success || parsed.data.machineId !== machineId || (parsed.data.enabled && !parsed.data.installed)) {
    throw new Error(translate("people.machines.startupInvalid"))
  }
  return parsed.data
}

export const getDesktopDaemonAutostart = (machineId: string, ownerUserId: string, remote = false) => requestStartup(machineId, ownerUserId, undefined, remote)
export const changeDesktopDaemonAutostart = (machineId: string, ownerUserId: string, action: DaemonAutostartAction, remote = false) => requestStartup(machineId, ownerUserId, action, remote)
