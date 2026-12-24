import { REMOTE_STARTUP_MIN_VERSION, isPresenceOnline, releaseVersionGte } from "@alook/shared"
import { isDesktop, isTauri } from "@alook/shared/mode"
import type { MachineSummary } from "@/hooks/community/use-machines"
import type { LocalDaemonStateSnapshot } from "@/lib/community/desktop-local-daemon"

export function startupAccess(
  machine: MachineSummary,
  owner: string | null | undefined,
  localMachines: LocalDaemonStateSnapshot["localMachines"],
) {
  if (!owner || !isTauri() || !isDesktop()) return
  const local = localMachines.find(entry => entry.machineId === machine.id)
  if (local) return local.ownerUserId === owner ? { autostartOwnerId: owner, remoteStartup: false } : undefined
  if (machine.platform === "linux" && isPresenceOnline(machine.status) && releaseVersionGte(machine.daemonVersion, REMOTE_STARTUP_MIN_VERSION)) {
    return { autostartOwnerId: owner, remoteStartup: true }
  }
}
