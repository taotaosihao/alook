"use client"

import { useId, useMemo, useState, type SubmitEvent } from "react"
import { Hand, Maximize2, Mic, MicOff, Minimize2, MonitorUp, PhoneOff, SwitchCamera, Video, VideoOff } from "lucide-react"
import { ArrowUp } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { IconButton } from "@/components/ui/icon-button"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { CALL_QUICK_MAX_TEXT, CALL_QUICK_MAX_TURNS } from "@alook/shared/call-quick"
import { useBotWorkingBadgeState } from "@/hooks/community/use-bot-clones"
import { useBotCall } from "@/hooks/community/use-bot-call"
import { useCallCamera } from "@/hooks/community/use-call-camera"
import { useFloatingWindow } from "@/hooks/use-floating-window"
import { useHoverCapable } from "@/hooks/use-hover-capable"
import type { CallChat } from "@/lib/community/calls/call-results"
import type { CallMessage, CallMode } from "@/lib/community/calls/call-store"
import type { DM } from "@/lib/community/models/people"
import type { SendAttachment } from "@/lib/community/models/message"
import { getNativeDesktopPlatform } from "@/lib/desktop-chrome/tauri-chrome-adapter"
import { useT } from "@/lib/i18n"
import { cn } from "@/lib/utils"
import { Avatar } from "../community-avatar"

function formatDuration(seconds: number) {
  const pad = (value: number) => String(value).padStart(2, "0")
  const hours = Math.floor(seconds / 3600)
  const rest = `${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`
  return hours > 0 ? `${hours}:${rest}` : rest
}

const noChats: readonly CallChat[] = []
const errorKeys = { denied: "call.micDenied", network: "call.speechNetwork", unavailable: "call.speechUnavailable" } as const
const controlSize = "size-11 rounded-full sm:size-14 [&_svg]:size-5"
const smallControl = "size-11 shrink-0 rounded-full sm:size-8"

/** A window over the pages. They stay usable, and it can be moved or made small. */
export function BotCallDialog({ dm, mode, messages, startSeq, sideChats = noChats, small, onSmall, onSend, onEnd }: {
  dm: DM
  mode: CallMode
  messages: readonly CallMessage[]
  /** Replies up to here were in the chat before the call. */
  startSeq: number
  /** The chats with other bots that got something to do in this call. */
  sideChats?: readonly CallChat[]
  small: boolean
  onSmall: (small: boolean) => void
  onSend: (bot: string, content: string, attachments: SendAttachment[] | undefined) => Promise<{ id: string; seq: number } | null>
  onEnd: () => void
}) {
  const t = useT()
  const titleId = useId()
  const hoverCapable = useHoverCapable()
  const { frame, handle } = useFloatingWindow()
  const { source, facing, failed, waitingForCamera, attach, capture, recentFrames, view, subscribeView, start, stop, flip } = useCallCamera(mode === "video")
  const [draft, setDraft] = useState("")
  const needsChat = t("call.needsChat")
  const replies = useMemo(() => messages
    .filter((message) => message.authorId === dm.userId && (message.seq ?? 0) > startSeq)
    .map((message) => ({ id: message.id, text: message.content?.trim() || needsChat })), [dm.userId, messages, needsChat, startSeq])
  const history = useMemo(() => messages
    .filter((message) => (message.seq ?? 0) <= startSeq && message.content?.trim())
    .slice(-CALL_QUICK_MAX_TURNS)
    .map((message) => ({ role: message.authorId === dm.userId ? "assistant" as const : "user" as const, text: message.content!.trim().slice(0, CALL_QUICK_MAX_TEXT) })), [dm.userId, messages, startSeq])
  const { isWorking } = useBotWorkingBadgeState(dm.userId)
  const chats = useMemo(() => [{ bot: dm.userId, messages, working: isWorking }, ...sideChats], [dm.userId, isWorking, messages, sideChats])
  const { state, setMuted, interrupt, say, retryListening } = useBotCall({ botUserId: dm.userId, botName: dm.name, history, replies, chats, waitingForCamera, capture, recentFrames, view, subscribeView, sendMessage: onSend })
  const speaking = state.phase === "speaking"
  const working = (state.tasks ?? []).filter(({ done }) => !done)
  const caller = state.tasks ? t("call.assistant") : dm.name
  const speechError = state.error === "unavailable" && getNativeDesktopPlatform() === "macos"
    ? t("call.checkDictation")
    : state.error && t(errorKeys[state.error])
  const canShareScreen = hoverCapable && typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getDisplayMedia)
  const cameraOn = source === "camera" || waitingForCamera
  const status = waitingForCamera ? t("call.startingCamera")
    : speaking ? t(state.duplex ? "call.speakingDuplex" : "call.speaking", { name: caller })
    : state.waiting && !state.quick ? t("call.waiting", { name: caller })
    : state.phase === "typing" ? t("call.typing")
    : state.muted ? t("call.muted")
    : state.waiting && isWorking ? t("call.thinkingOn", { name: dm.name })
    : state.phase === "connecting" ? t("call.connecting") : t("call.listening")

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft.trim()) return
    say(draft)
    setDraft("")
  }

  const timer = <span className="shrink-0 text-xs text-muted-foreground tabular-nums" aria-label={t("call.duration")} role="timer">{formatDuration(state.seconds)}</span>
  const problem = speechError || (state.sendFailed && t("call.sendFailed")) || (failed && t(failed === "screen" ? "call.screenFailed" : "call.cameraFailed"))
  const microphone = (
    <IconButton
      type="button"
      variant={state.muted ? "default" : "secondary"}
      className={small ? smallControl : controlSize}
      tooltip={t(state.muted ? "call.unmute" : "call.mute")}
      aria-pressed={state.muted}
      disabled={waitingForCamera || state.error !== null}
      onClick={() => setMuted(!state.muted)}
    >
      {state.muted ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}
    </IconButton>
  )

  return (
    <div className="pointer-events-none fixed top-[calc(var(--app-safe-area-top)+0.5rem)] right-[calc(var(--app-safe-area-right)+0.5rem)] bottom-[calc(var(--app-safe-area-bottom)+0.5rem)] left-[calc(var(--app-safe-area-left)+0.5rem)] z-40 flex items-start justify-end pt-12">
      <div
        ref={frame}
        role="dialog"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cn(
          "pointer-events-auto flex max-h-full max-w-full flex-col overflow-hidden rounded-xl bg-popover text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/10 outline-none",
          small ? "w-80 gap-2 p-2" : "h-144 w-md p-2",
        )}
        data-testid="bot-call"
        data-phase={state.phase}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || small) return
          event.stopPropagation()
          onSmall(true)
        }}
      >
        <header {...handle} className={cn("flex min-w-0 shrink-0 cursor-grab touch-none items-center gap-2 select-none active:cursor-grabbing", !small && "py-1 pl-2")}>
          {small && <Avatar label={dm.avatar} seed={dm.userId} size={32} ringColor="var(--popover)" />}
          <div className={cn("flex min-w-0 flex-1", small ? "flex-col" : "items-center justify-between gap-2")}>
            <div className="flex min-w-0 items-center gap-2">
              <h2 id={titleId} className="truncate font-heading text-base leading-snug font-medium">{dm.name}</h2>
              {small && timer}
            </div>
            {small ? <p role={problem ? "alert" : "status"} className={cn("truncate text-xs", problem ? "text-destructive" : "text-muted-foreground")}>{problem || (state.phase === "listening" && working.length > 0 ? t("call.taskOpen", { name: working[0]!.bot.name, time: formatDuration(state.seconds - working[0]!.since) }) : status)}</p> : timer}
          </div>
          {small && microphone}
          <IconButton type="button" variant="ghost" className={smallControl} tooltip={t(small ? "call.expand" : "call.shrink")} onClick={() => { onSmall(!small) }}>
            {small ? <Maximize2 aria-hidden="true" /> : <Minimize2 aria-hidden="true" />}
          </IconButton>
          {small && (
            <IconButton type="button" variant="destructive" className={smallControl} tooltip={t("call.end")} onClick={onEnd}>
              <PhoneOff aria-hidden="true" />
            </IconButton>
          )}
        </header>

        <div className={cn("relative min-h-0 overflow-hidden rounded-xl @container-size", small ? (source ? "h-32 bg-muted" : "hidden") : "mx-2 flex-1", !small && source && "min-h-[min(6rem,20%)] bg-muted")}>
          <video
            ref={attach}
            autoPlay
            muted
            playsInline
            aria-label={t(source === "screen" ? "call.screenPreview" : "call.cameraPreview")}
            className={cn("absolute inset-0 size-full object-contain", !source && "hidden", source === "camera" && facing === "user" && "-scale-x-100")}
          />
          <div className={small ? "hidden" : source ? "absolute right-2 bottom-2" : "flex size-full items-center justify-center bg-muted [@container(height<3rem)]:hidden"}>
            <div className={cn("rounded-full", !source && "size-[min(6rem,90cqh)] *:size-full!", speaking && "ring-4 ring-ring/50 motion-safe:animate-pulse")}>
              <Avatar label={dm.avatar} seed={dm.userId} size={source ? 48 : 96} ringColor="var(--muted)" />
            </div>
          </div>
        </div>

        {!small && <>
          <ScrollArea className="mx-2 min-h-0" contentClassName="flex flex-col gap-2 py-2">
            <p role="status" className={cn("text-center text-sm font-medium", state.phase === "typing" && !state.waiting && "sr-only")}>{status}</p>
            {(state.hearing || state.said) && (
              <p className="line-clamp-2 text-center text-sm text-muted-foreground" data-testid="bot-call-said">{state.hearing || state.said}</p>
            )}
            {(state.quick || state.reply) && (
              <div className="flex flex-col gap-2 rounded-lg bg-muted p-3 text-sm wrap-anywhere whitespace-pre-wrap">
                {state.quick && <p className={cn(state.reply && "text-muted-foreground")} data-testid="bot-call-quick">{state.quick}</p>}
                {state.reply && <p data-testid="bot-call-reply">{state.reply}</p>}
              </div>
            )}
            {working.length > 0 && (
              <ul className="flex flex-col gap-1" aria-label={t("call.tasks")}>
                {working.map(({ id, bot, text, since }) => (
                  <li key={id} className="flex min-w-0 gap-2 text-xs text-muted-foreground">
                    <span className="shrink-0 tabular-nums">{t("call.taskOpen", { name: bot.name, time: formatDuration(state.seconds - since) })}</span>
                    <span className="truncate">{text}</span>
                  </li>
                ))}
              </ul>
            )}
            {source && <p className="text-center text-xs text-muted-foreground">{t("call.pictureHint")}</p>}
            {failed && <p role="alert" className="text-center text-sm text-destructive">{t(failed === "screen" ? "call.screenFailed" : "call.cameraFailed")}</p>}
            {state.sendFailed && <p role="alert" className="text-center text-sm text-destructive">{t("call.sendFailed")}</p>}
            {speechError && (
              <div className="flex flex-wrap items-center justify-center gap-2">
                <p role="alert" className="text-center text-sm text-destructive">{speechError}</p>
                <Button type="button" variant="outline" className="max-sm:min-h-11" onClick={retryListening}>{t("call.retryMic")}</Button>
              </div>
            )}
          </ScrollArea>

          {state.phase === "typing" && (
            <form className="flex shrink-0 items-center gap-2 px-2 pb-2" onSubmit={submit}>
              <Input
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={t("call.typePlaceholder")}
                aria-label={t("call.typePlaceholder")}
                enterKeyHint="send"
                className="max-sm:h-11"
              />
              <IconButton type="submit" className="max-sm:size-11" tooltip={t("call.sendTyped")} disabled={!draft.trim()}>
                <ArrowUp aria-hidden="true" />
              </IconButton>
            </form>
          )}

          <div className="flex shrink-0 flex-wrap items-center justify-center gap-2 px-2 pb-2 sm:gap-4">
            {speaking ? (
              <IconButton type="button" variant="secondary" className={controlSize} tooltip={t("call.interrupt")} onClick={interrupt}>
                <Hand aria-hidden="true" />
              </IconButton>
            ) : microphone}
            <IconButton
              type="button"
              variant="secondary"
              className={controlSize}
              tooltip={t(cameraOn ? "call.cameraOff" : "call.cameraOn")}
              onClick={() => { if (cameraOn) stop(); else void start("camera") }}
            >
              {cameraOn ? <Video aria-hidden="true" /> : <VideoOff aria-hidden="true" />}
            </IconButton>
            {source === "camera" && !hoverCapable && (
              <IconButton type="button" variant="secondary" className={controlSize} tooltip={t("call.flipCamera")} onClick={() => { void flip() }}>
                <SwitchCamera aria-hidden="true" />
              </IconButton>
            )}
            {canShareScreen && (
              <IconButton
                type="button"
                variant={source === "screen" ? "default" : "secondary"}
                className={controlSize}
                tooltip={t(source === "screen" ? "call.stopScreen" : "call.shareScreen")}
                onClick={() => { if (source === "screen") stop(); else void start("screen") }}
              >
                <MonitorUp aria-hidden="true" />
              </IconButton>
            )}
            <Button type="button" variant="destructive" className="h-11 rounded-full sm:h-14 sm:px-4" onClick={onEnd}>
              <PhoneOff aria-hidden="true" />
              {t("call.end")}
            </Button>
          </div>
        </>}
      </div>
    </div>
  )
}
