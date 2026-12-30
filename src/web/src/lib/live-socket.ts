import { isLocalServiceEnvironment, resolveLocalDefaultWsPort } from "@/lib/utils"
import { websocketUrl } from "@/lib/websocket-url"

/** The address of a live connection that was prepared for this page. */
export function liveSocketUrl(target: "call" | "meeting", parameters: Record<string, string>): string {
  const address = isLocalServiceEnvironment()
    ? websocketUrl(target, { local: true, port: resolveLocalDefaultWsPort() })
    : websocketUrl(target, { local: false, origin: location.origin })
  return `${address}?${new URLSearchParams(parameters)}`
}
