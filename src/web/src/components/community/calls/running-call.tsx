"use client"

import { useAutoReloadBlocker } from "@/hooks/use-auto-reload-blocker"
import { useCommunityRouter } from "@/contexts/community/module-route"
import { useCallChats, useFollowedChat } from "@/hooks/community/use-running-call"
import type { CallChat } from "@/lib/community/calls/call-results"
import { callStore, type OpenCall, type SideChat } from "@/lib/community/calls/call-store"
import type { SendAttachment } from "@/lib/community/models/message"
import { dmHref } from "@/lib/community/navigation/community-route"
import { BotCallDialog } from "./bot-call-dialog"

const always = () => true

function FollowedChat({ chat, onChange }: { chat: SideChat; onChange: (chat: CallChat) => void }) {
  useFollowedChat(chat, onChange)
  return null
}

/** Follows the chats of the call, also while another page is open. */
export function RunningCall({ call: { dm, mode }, onSend }: {
  call: OpenCall
  onSend: (bot: string, content: string, attachments: SendAttachment[] | undefined) => Promise<{ id: string; seq: number } | null>
}) {
  const { small, sideChats, start, talk, others, onOther } = useCallChats(dm.id)
  const router = useCommunityRouter()
  useAutoReloadBlocker(always)
  if (!start) return null
  const openChat = (bot: string) => {
    const dmId = bot === dm.userId ? dm.id : sideChats.find((chat) => chat.bot === bot)?.dmId
    if (!dmId) return
    callStore.shrink(true)
    router.push(dmHref(dmId))
  }
  return <>
    {sideChats.map((chat) => <FollowedChat key={chat.dmId} chat={chat} onChange={onOther} />)}
    <BotCallDialog dm={dm} mode={mode} messages={talk} startSeq={start.seq} sideChats={others} small={small} onSmall={callStore.shrink} onSend={onSend} onOpenChat={openChat} onEnd={callStore.end} />
  </>
}
