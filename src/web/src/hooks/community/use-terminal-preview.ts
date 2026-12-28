"use client"

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type UIEvent } from "react"
import { useQuery } from "@tanstack/react-query"
import { TerminalPreviewResponseSchema } from "@alook/shared"
import { botsOptions, type BotsResourceResponse } from "@/lib/community/bots/bots"
import type { Member } from "@/lib/community/models/people"
import { ApiError } from "@/lib/errors"
import { useCommunityMutationOrigin } from "./community-origin"

export type TerminalBot = Pick<Member, "userId" | "name">

const LIVE_MS = 1_000
const WAITING_MS = 3_000
const RETRY_MS = 5_000
const TIMEOUT_MS = 15_000

const terminalBotIds = (data: BotsResourceResponse) =>
  data.bots.filter((bot) => bot.runtime === "claude-ssh-tui").map((bot) => bot.id)

/** The terminals of this chat: my bots here that run Claude in tmux on another machine. */
export function useChatTerminal(channelId: string, members: readonly TerminalBot[]) {
  // The app shell keeps this list loaded. Opening a chat must not fetch it again.
  const { data: ids } = useQuery({ ...botsOptions(), enabled: false, select: terminalBotIds })
  const bots = useMemo(() => members.filter((member) => ids?.includes(member.userId)), [ids, members])
  const [openIn, setOpenIn] = useState<string | null>(null)
  const toggle = useCallback(() => setOpenIn((current) => (current === channelId ? null : channelId)), [channelId])
  return { bots, open: openIn === channelId && bots.length > 0, toggle: bots.length > 0 ? toggle : undefined }
}

/** Keeps the end of the screen in view until the reader scrolls up. */
export function useFollowEnd(screen: string) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  useLayoutEffect(() => {
    if (atEnd.current && viewportRef.current) viewportRef.current.scrollTop = viewportRef.current.scrollHeight
  }, [screen])
  const onScroll = useCallback(({ currentTarget }: UIEvent<HTMLElement>) => {
    atEnd.current = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 24
  }, [])
  return { viewportRef, onScroll }
}

export function useTerminalPreview(botId: string, channelId: string) {
  const origin = useCommunityMutationOrigin()
  const ownerUserId = origin.registry?.accountId
  const { data, error } = useQuery({
    queryKey: ["terminal-preview", ownerUserId, botId, channelId],
    queryFn: async ({ signal }) => TerminalPreviewResponseSchema.parse(await origin.fetch<unknown>(
      `/api/community/bots/${encodeURIComponent(botId)}/terminal-preview`,
      { method: "POST", body: JSON.stringify({ ownerUserId, channelId }), signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) },
    )),
    enabled: Boolean(ownerUserId),
    gcTime: 0,
    staleTime: 0,
    retry: false,
    refetchInterval: ({ state }) => (state.status === "error" ? RETRY_MS : state.data?.state === "live" ? LIVE_MS : WAITING_MS),
  })
  // An old screen must not pass for the live one.
  if (error) {
    const status = error instanceof ApiError ? error.status : 0
    return { state: status === 409 ? "upgrade" as const : status === 503 ? "offline" as const : "failed" as const }
  }
  return data ?? { state: "loading" as const }
}
