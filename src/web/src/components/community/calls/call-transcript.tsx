import { memo, useRef } from "react"
import { toSpokenText } from "@alook/shared/call-text"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { useWorkTraceFollowLive } from "@/hooks/community/use-work-trace-follow-live"
import type { CallLine } from "@/lib/community/calls/call-lines"
import { useT } from "@/lib/i18n"
import { cn } from "@/lib/utils"
import { Avatar } from "../community-avatar"

const nameOf = (by: CallLine["by"]) => typeof by === "object" ? by.id : by

/** What was said so far, like captions that stay. What a bot found out is longer, so its start is shown and the rest is in its chat. */
export const CallTranscript = memo(function CallTranscript({ lines, hearing, voice, onOpenChat }: {
  lines: readonly CallLine[]
  /** Being said by the caller right now. */
  hearing: string
  /** Who speaks in this call. */
  voice: string
  onOpenChat: (bot: string) => void
}) {
  const t = useT()
  const viewport = useRef<HTMLDivElement>(null)
  useWorkTraceFollowLive({ viewportRef: viewport, active: true })
  const shown = hearing ? [...lines, { key: 0, by: "caller" as const, text: hearing }] : lines
  return (
    <ScrollArea className="min-h-0 flex-1" viewportRef={viewport} contentClassName="p-2">
      <ol aria-label={t("call.transcript")} className="flex flex-col text-sm" data-testid="bot-call-lines">
        {shown.map(({ key, by, text }, index) => {
          const previous = shown[index - 1]
          const first = !previous || nameOf(previous.by) !== nameOf(by)
          return (
            <li key={key} className={cn(index > 0 && (first ? "mt-4" : "mt-2"))}>
              {first && typeof by === "string" && <p className="text-xs text-muted-foreground">{by === "caller" ? t("call.you") : voice}</p>}
              {typeof by === "object" ? (
                <div className="flex flex-col gap-2 rounded-lg bg-muted p-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Avatar label={by.name.slice(0, 1)} seed={by.id} size={20} ringColor="var(--muted)" />
                    <span className="min-w-0 flex-1 truncate text-xs font-medium">{by.name}</span>
                    <Button type="button" variant="link" size="xs" onClick={() => { onOpenChat(by.id) }}>{t("call.openChat")}</Button>
                  </div>
                  <p className="line-clamp-4 wrap-anywhere whitespace-pre-line">{toSpokenText(text, t("call.codeNotice"))}</p>
                </div>
              ) : (
                <p className={cn("wrap-anywhere whitespace-pre-line", by === "caller" && "text-muted-foreground")}>{by === "voice" ? toSpokenText(text, t("call.codeNotice")) : text}</p>
              )}
            </li>
          )
        })}
      </ol>
    </ScrollArea>
  )
})
