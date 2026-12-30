import { COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION } from "@alook/shared/community-contract"
import type { ApiRequestOptions } from "@/lib/api/client"
import { ApiError } from "@/lib/errors"
import { SESSION_ACCOUNT_HEADER } from "@/lib/session-account"
import { liveSocketUrl } from "@/lib/live-socket"

/** Asks for a live session with this bot and connects to it. */
export async function openCallConnection(botUserId: string, account: Pick<ApiRequestOptions, "authenticationAccount">, signal: AbortSignal): Promise<WebSocket> {
  const response = await fetch("/api/community/calls/session", {
    method: "POST",
    signal,
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      [COMMUNITY_CONTRACT_HEADER]: String(COMMUNITY_CONTRACT_VERSION),
      ...(account.authenticationAccount ? { [SESSION_ACCOUNT_HEADER]: account.authenticationAccount } : {}),
    },
    body: JSON.stringify({ botUserId }),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new ApiError("Live call failed", response.status)
  }
  const { id } = await response.json() as { id: string }
  return new WebSocket(liveSocketUrl("call", { id }))
}
