import { useCallback } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useCommunityMutationOrigin } from "./community-origin"

const PATH = "/api/community/default-bot"

/** The bot for whatever the owner asks of none in particular. Null while they have not chosen one. */
export function useDefaultBot(enabled = true) {
  const client = useQueryClient()
  const origin = useCommunityMutationOrigin()
  const account = origin.registry?.accountId
  const { data, isPending } = useQuery({
    queryKey: ["default-bot", account], enabled: enabled && Boolean(account), staleTime: 60_000, retry: false,
    queryFn: ({ signal }) => origin.fetch<{ botId: string | null }>(PATH, { signal }),
  })
  const choose = useCallback(async (botId: string) => {
    const { token } = origin.begin()
    client.setQueryData(["default-bot", account], await origin.request<{ botId: string }>(token, PATH, { method: "PUT", body: JSON.stringify({ botId }) }))
  }, [account, client, origin])
  return { botId: data?.botId ?? null, isPending, choose }
}
