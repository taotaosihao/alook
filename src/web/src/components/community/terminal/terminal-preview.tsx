"use client"

import { useMemo, useState, type KeyboardEvent, type SyntheticEvent } from "react"
import type { TerminalInputKey } from "@alook/shared"
import { ArrowUp, Folder, Terminal, X } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { IconButton } from "@/components/ui/icon-button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { useFollowEnd, useTerminalInput, useTerminalPreview, type TerminalBot } from "@/hooks/community/use-terminal-preview"
import { tid } from "@/lib/community/testids"
import { useT } from "@/lib/i18n"
import { parseAnsi } from "@/lib/terminal/ansi"
import { cn } from "@/lib/utils"
import { RemoteFilesPanel } from "./remote-files-panel"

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

const QUICK_KEYS: readonly { readonly key: TerminalInputKey; readonly label: string }[] = [
  { key: "Escape", label: "Esc" },
  { key: "C-c", label: "Ctrl+C" },
  { key: "Tab", label: "Tab" },
  { key: "BTab", label: "⇧Tab" },
  { key: "Up", label: "↑" },
  { key: "Down", label: "↓" },
  { key: "Enter", label: "↵" },
]

function TerminalInputBar({ botId, botName, channelId }: {
  botId: string
  botName: string
  channelId: string
}) {
  const t = useT()
  const [value, setValue] = useState("")
  const { sendInput, sending, error } = useTerminalInput(botId, channelId)

  const handleSubmit = async (event: SyntheticEvent) => {
    event.preventDefault()
    if (sending) return
    const payload = value.length > 0 ? { text: value, submit: true } : { key: "Enter" as const }
    const ok = await sendInput(payload)
    if (ok && value.length > 0) setValue("")
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (sending || event.nativeEvent.isComposing) return
    if (event.key === "Escape") {
      event.preventDefault()
      void sendInput({ key: "Escape" })
      return
    }
    if (event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === "c") {
      const target = event.currentTarget
      if (target.selectionStart === target.selectionEnd) {
        event.preventDefault()
        void sendInput({ key: "C-c" })
      }
      return
    }
    if (value.length === 0 && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault()
      void sendInput({ key: event.key === "ArrowUp" ? "Up" : "Down" })
    }
  }

  return (
    <div className="border-t border-border bg-muted/20 px-2 py-1.5">
      <div className="mb-1.5 flex items-center gap-1 overflow-x-auto scrollbar-none">
        {QUICK_KEYS.map(({ key, label }) => (
          <Button
            key={key}
            type="button"
            size="xs"
            variant="ghost"
            disabled={sending}
            data-testid={tid.terminalKey(key)}
            className="h-6 shrink-0 rounded-md border border-border/70 bg-background/60 px-2 font-mono text-xs text-muted-foreground hover:text-foreground"
            onClick={() => { void sendInput({ key }) }}
          >
            {label}
          </Button>
        ))}
      </div>
      <form onSubmit={(e) => { void handleSubmit(e) }} className="flex items-center gap-1.5">
        <input
          type="text"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={sending}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-label={t("chat.terminal.inputAria")}
          data-testid={tid.terminalInput}
          placeholder={t("chat.terminal.inputPlaceholder")}
          className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
        />
        <IconButton
          type="submit"
          variant="secondary"
          size="icon-sm"
          disabled={sending}
          data-testid={tid.terminalInputSend}
          tooltip={t("chat.terminal.inputSend")}
          className="size-8 shrink-0"
        >
          <ArrowUp className="size-3.5" />
        </IconButton>
      </form>
      {error ? (
        <p role="status" className="mt-1 text-xs text-destructive">
          {error in NOTICES ? t(NOTICES[error as keyof typeof NOTICES], { name: botName }) : t("chat.terminal.inputFailed")}
        </p>
      ) : null}
    </div>
  )
}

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

/** The live tmux screen and remote file browser of a bot in this chat, right above the input box. */
export function TerminalPreview({ channelId, bots, onClose }: {
  channelId: string
  bots: readonly TerminalBot[]
  onClose: () => void
}) {
  const t = useT()
  const [botId, setBotId] = useState<string | null>(null)
  const [tab, setTab] = useState<"terminal" | "files">("terminal")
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
          <div role="tablist" className="flex shrink-0 items-center gap-0.5 rounded-lg bg-muted/60 p-0.5">
            <Button
              type="button"
              role="tab"
              size="xs"
              data-testid={tid.terminalTab}
              aria-selected={tab === "terminal"}
              variant={tab === "terminal" ? "secondary" : "ghost"}
              className="h-6 gap-1 px-2 text-xs"
              onClick={() => setTab("terminal")}
            >
              <Terminal className="size-3" aria-hidden="true" />
              {t("chat.terminal.tabTerminal")}
            </Button>
            <Button
              type="button"
              role="tab"
              size="xs"
              data-testid={tid.terminalFilesTab}
              aria-selected={tab === "files"}
              variant={tab === "files" ? "secondary" : "ghost"}
              className="h-6 gap-1 px-2 text-xs"
              onClick={() => setTab("files")}
            >
              <Folder className="size-3" aria-hidden="true" />
              {t("chat.terminal.tabFiles")}
            </Button>
          </div>
          <IconButton variant="ghost" size="icon-sm" className="size-11 sm:size-7" tooltip={t("chat.terminal.hide")} onClick={onClose}>
            <X className="size-4" />
          </IconButton>
        </header>
        {tab === "files" ? (
          <RemoteFilesPanel key={bot.userId} botId={bot.userId} botName={bot.name} channelId={channelId} />
        ) : preview.state === "live" ? (
          <>
            <TerminalScreen key={bot.userId} screen={preview.screen} />
            <TerminalInputBar key={`${bot.userId}-input`} botId={bot.userId} botName={bot.name} channelId={channelId} />
          </>
        ) : (
          <p role="status" className={cn("grid place-items-center px-3 py-6 text-center text-sm text-muted-foreground", preview.state === "loading" && SCREEN_HEIGHT)}>{t(NOTICES[preview.state], { name: bot.name })}</p>
        )}
      </section>
    </div>
  )
}
