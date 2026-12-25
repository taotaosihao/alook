"use client"

import { Badge } from "@/components/ui/badge"
import { tid } from "@/lib/community/testids"
import { cn } from "@/lib/utils"
import { useT } from "@/lib/i18n"
import { richMessage } from "@/lib/i18n/rich-message"

export function TypingIndicator({
  names,
  className,
}: {
  names: string[]
  className?: string
}) {
  const t = useT()
  if (names.length === 0) return null
  const who = names.length === 1
    ? names[0]
    : names.length <= 3
      ? t("chat.msg.typingFewNames", { names: names.slice(0, -1).join(", "), last: names[names.length - 1]! })
      : t("chat.reaction.personMany", { count: names.length })
  const label = richMessage(t(names.length === 1 ? "chat.msg.typingOne" : "chat.msg.typingMany"), {
    name: <span className="font-medium text-foreground">{who}</span>,
  })
  return (
    <Badge
      variant="ghost"
      data-testid={tid.typingIndicator}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className={cn(
        "pointer-events-none h-8 border-border bg-background min-w-0 max-w-full gap-2 text-muted-foreground",
        className,
      )}
    >
      <span className="flex shrink-0 gap-1">
        <span className="size-1.5 rounded-full bg-muted-foreground motion-safe:animate-[typing-dot_1.4s_ease-in-out_infinite]" />
        <span className="size-1.5 rounded-full bg-muted-foreground motion-safe:animate-[typing-dot_1.4s_ease-in-out_160ms_infinite]" />
        <span className="size-1.5 rounded-full bg-muted-foreground motion-safe:animate-[typing-dot_1.4s_ease-in-out_320ms_infinite]" />
      </span>
      <span className="min-w-0 truncate">{label}</span>
    </Badge>
  )
}
