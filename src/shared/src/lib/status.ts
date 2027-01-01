

export function isPresenceOnline(status: string | null | undefined): boolean {
  return status === "online"
}
export function isPresenceOffline(status: string | null | undefined): boolean {
  return status === "offline"
}

/** A machine can be connected while the runtime of one of its bots is not there. Then that bot cannot be reached. */
export function hasHealthyRuntime(runtimes: readonly { id: string; status?: string }[], runtime: string): boolean {
  return runtimes.some(({ id, status }) => id === runtime && status !== "unhealthy")
}
