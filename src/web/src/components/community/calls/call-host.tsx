"use client"

import { useCurrentUser } from "@/contexts/community/current-user"
import { useDmMessageSender } from "@/hooks/community/use-dm-message-sender"
import { useCallEndsWithHost, useOpenCall } from "@/hooks/community/use-open-call"
import { openCallChat } from "@/lib/community/calls/call-connection"
import { callStore } from "@/lib/community/calls/call-store"
import { overlayLoad } from "@/lib/overlay-load"
import { createPreloadableLazy } from "@/lib/preloadable-lazy"

const Running = createPreloadableLazy(() => import("./running-call").then((module) => module.RunningCall)).Component

/** Lives beside the pages, so a call goes on while the user looks at something else. */
export function CallHost() {
  const { call } = useOpenCall()
  const { id, name, avatar } = useCurrentUser()
  // Not part of the call itself: what was said just before hanging up still goes out.
  const { accept } = useDmMessageSender()
  useCallEndsWithHost()
  if (!call) return null
  const { dm } = call
  return <Running loadControl={overlayLoad(callStore.end)} call={call} onSend={async (bot, content, attachments) => {
    try {
      const dmId = bot === dm.userId ? dm.id : await openCallChat(bot)
      const receipt = accept({ dmId, content, attachments, author: { id, name, avatar } })
      const sent = receipt.accepted && await receipt.committed
      if (!sent || !sent.ok) return null
      if (dmId !== dm.id) callStore.follow({ bot, dmId })
      return { id: sent.message.id, seq: sent.message.seq ?? 0 }
    } catch {
      // Without a connection there is nothing to send with.
      return null
    }
  }} />
}
