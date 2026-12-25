import { UnresolvedMainSkeleton } from "../shell/unresolved-main-skeleton"
import { useT } from "@/lib/i18n"

export function ChannelLoadingFrame() {
  const t = useT()
  return (
    <div
      aria-busy="true"
      aria-label={t("chat.channel.loadingConversation")}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <UnresolvedMainSkeleton />
      <span className="sr-only">{t("chat.channel.loadingConversation")}</span>
    </div>
  )
}
