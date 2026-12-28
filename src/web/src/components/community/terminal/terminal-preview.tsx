"use client"

import { useMemo, useState } from "react"
import { X } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { IconButton } from "@/components/ui/icon-button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { useFollowEnd, useTerminalPreview, type TerminalBot } from "@/hooks/community/use-terminal-preview"
import { tid } from "@/lib/community/testids"
import { useT } from "@/lib/i18n"
import { parseAnsi } from "@/lib/terminal/ansi"
import { cn } from "@/lib/utils"

const NOTICES = {
  loading: "chat.terminal.loading",
  idle: "chat.terminal.idle",
  unreachable: "chat.terminal.unreachable",
  not_configured: "chat.terminal.notConfigured",
  offline: "chat.terminal.offline",
  upgrade: "chat.terminal.upgrade",
  failed: "chat.terminal.failed",
} as const

const SCREEN_HEIGHT = "h-[38dvh] max-h-96"

function TerminalScreen({ screen }: { screen: string }) {
  const { viewportRef, onScroll } = useFollowEnd(screen)
  const spans = useMemo(() => parseAnsi(screen), [screen])
  return (
    <ScrollArea
      orientation="both"
      viewportRef={viewportRef}
      viewportClassName={cn(SCREEN_HEIGHT, "overscroll-contain")}
      viewportProps={{ onScroll }}
    >
      <pre data-testid={tid.terminalScreen} className="w-max min-w-full px-3 py-2 font-mono text-xs leading-tight">
        {spans.map(({ text, style }, index) => (
          // eslint-disable-next-line react/no-array-index-key -- the whole screen is replaced every time
          <span key={index} style={style}>{text}</span>
        ))}
      </pre>
    </ScrollArea>
  )
}

/** The live tmux screen of a bot in this chat, right above the input box. Watching only. */
export function TerminalPreview({ channelId, bots, onClose }: {
  channelId: string
  bots: readonly TerminalBot[]
  onClose: () => void
}) {
  const t = useT()
  const [botId, setBotId] = useState<string | null>(null)
  const bot = bots.find(({ userId }) => userId === botId) ?? bots[0]!
  const preview = useTerminalPreview(bot.userId, channelId)
  return (
    <div className="pl-(--community-composer-inline-start) pr-(--community-composer-inline-end) pb-2">
      <section
        aria-label={t("chat.terminal.title", { name: bot.name })}
        data-testid={tid.terminalPreview}
        className="dark overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-(--e1)"
      >
        <header className="flex items-center gap-2 border-b border-border py-1 pl-3 pr-1">
          {bots.length > 1 ? (
            <div role="group" aria-label={t("chat.terminal.choose")} className="flex min-w-0 flex-1 flex-wrap gap-1">
              {bots.map(({ userId, name }) => (
                <Button key={userId} size="xs" variant={userId === bot.userId ? "secondary" : "ghost"} aria-pressed={userId === bot.userId} onClick={() => setBotId(userId)}>
                  {name}
                </Button>
              ))}
            </div>
          ) : (
            <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{t("chat.terminal.title", { name: bot.name })}</p>
          )}
          <IconButton variant="ghost" size="icon-sm" className="size-11 sm:size-7" tooltip={t("chat.terminal.hide")} onClick={onClose}>
            <X className="size-4" />
          </IconButton>
        </header>
        {preview.state === "live"
          ? <TerminalScreen key={bot.userId} screen={preview.screen} />
          : <p role="status" className={cn("grid place-items-center px-3 py-6 text-center text-sm text-muted-foreground", preview.state === "loading" && SCREEN_HEIGHT)}>{t(NOTICES[preview.state], { name: bot.name })}</p>}
      </section>
    </div>
  )
}
