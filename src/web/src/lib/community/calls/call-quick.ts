import type { CallQuickRequest } from "@alook/shared/call-quick"
import { COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION } from "@alook/shared/community-contract"
import type { ApiRequestOptions } from "@/lib/api/client"
import { ApiError } from "@/lib/errors"
import { SESSION_ACCOUNT_HEADER } from "@/lib/session-account"

/** Yields the instant answer to something said in a call, piece by piece. */
export async function* streamQuickAnswer(request: CallQuickRequest, signal: AbortSignal, account: Pick<ApiRequestOptions, "authenticationAccount">): AsyncGenerator<string> {
  const response = await fetch("/api/community/calls/quick", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
    headers: {
      "Content-Type": "application/json",
      [COMMUNITY_CONTRACT_HEADER]: String(COMMUNITY_CONTRACT_VERSION),
      ...(account.authenticationAccount ? { [SESSION_ACCOUNT_HEADER]: account.authenticationAccount } : {}),
    },
    body: JSON.stringify(request),
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new ApiError("Quick answer failed", response.status)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      yield decoder.decode(value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}
