import { useCallback, useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { CALL_QUICK_MAX_TURNS } from "@alook/shared/call-quick"
import { useCurrentUser } from "@/contexts/community/current-user"
import type { CallChat } from "@/lib/community/calls/call-results"
import { callStore, type CallMessage, type SideChat } from "@/lib/community/calls/call-store"
import { useT } from "@/lib/i18n"
import { useCommunityRuntime } from "@/stores/community/runtime"
import { useBotWorkingBadgeState } from "./use-bot-clones"
import { useDmMessages } from "./use-messages"
import { useOpenCall } from "./use-open-call"

function useNewestMessages(dmId: string) {
  const { messages, hasMoreNewer, isLoading, isError, jumpToPresent } = useDmMessages(dmId, { viewerUserId: useCurrentUser().id })
  useEffect(() => { if (hasMoreNewer) void jumpToPresent() }, [hasMoreNewer, jumpToPresent])
  return { messages, isError, isReady: !isLoading && !isError && !hasMoreNewer }
}

/** Reports what is said in one more chat. */
export function useFollowedChat({ bot, dmId }: SideChat, onChange: (chat: CallChat) => void) {
  const { messages } = useNewestMessages(dmId)
  const { isWorking } = useBotWorkingBadgeState(bot)
  useEffect(() => { onChange({ bot, messages, working: isWorking }) }, [bot, isWorking, messages, onChange])
}

/** The chats of the running call. `start` is null until it is known how its own chat was before. */
export function useCallChats(dmId: string) {
  const t = useT()
  const { small, sideChats } = useOpenCall()
  const { ui } = useCommunityRuntime()
  const { messages, isError, isReady } = useNewestMessages(dmId)
  const [start, setStart] = useState<{ seq: number; before: readonly CallMessage[] } | null>(null)
  if (!start && isReady) setStart({
    seq: messages.reduce((seq, message) => Math.max(seq, message.seq ?? 0), 0),
    before: messages.filter((message) => message.content?.trim()).slice(-CALL_QUICK_MAX_TURNS),
  })
  const failed = isError && !start
  useEffect(() => {
    if (!failed) return
    toast.error(t("call.noChat"))
    callStore.end()
  }, [failed, t])
  useEffect(() => {
    ui.actions.setCallConversations([dmId, ...sideChats.map((chat) => chat.dmId)])
    return () => { ui.actions.setCallConversations([]) }
  }, [dmId, sideChats, ui])
  const [others, setOthers] = useState<readonly CallChat[]>([])
  const onOther = useCallback((chat: CallChat) => { setOthers((all) => [...all.filter(({ bot }) => bot !== chat.bot), chat]) }, [])
  const talk = useMemo(() => start ? [...start.before, ...messages.filter((message) => (message.seq ?? 0) > start.seq)] : [], [messages, start])
  return { small, sideChats, start, talk, others, onOther }
}
