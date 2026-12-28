import type { CallRecordRequest } from "@alook/shared/call-quick"
import { COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION } from "@alook/shared/community-contract"
import type { ApiRequestOptions } from "@/lib/api/client"
import { SESSION_ACCOUNT_HEADER } from "@/lib/session-account"

const RECORD_LIMIT_MS = 3_000

/** Keeps a part of the call in the chat. It must also work while the page closes. */
export async function postCallRecord(record: CallRecordRequest, account: Pick<ApiRequestOptions, "authenticationAccount">): Promise<boolean> {
  try {
    const response = await fetch("/api/community/calls/record", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      keepalive: true,
      signal: AbortSignal.timeout(RECORD_LIMIT_MS),
      headers: {
        "Content-Type": "application/json",
        [COMMUNITY_CONTRACT_HEADER]: String(COMMUNITY_CONTRACT_VERSION),
        ...(account.authenticationAccount ? { [SESSION_ACCOUNT_HEADER]: account.authenticationAccount } : {}),
      },
      body: JSON.stringify(record),
    })
    await response.body?.cancel()
    return response.ok
  } catch {
    return false
  }
}
