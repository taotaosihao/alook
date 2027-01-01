"use client"

import { useId, useMemo, useState, type SubmitEvent } from "react"
import { Hand, Maximize2, Mic, MicOff, Minimize2, MonitorUp, PhoneOff, SwitchCamera, Video, VideoOff } from "lucide-react"
import { AlookLogoMark } from "@/components/brand/alook-logo-mark"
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
import type { PassedTask } from "@/lib/community/calls/call-session"
import type { CallMessage, CallMode } from "@/lib/community/calls/call-store"
import type { DM } from "@/lib/community/models/people"
import type { SendAttachment } from "@/lib/community/models/message"
import { getNativeDesktopPlatform } from "@/lib/desktop-chrome/tauri-chrome-adapter"
import { useT } from "@/lib/i18n"
import { cn } from "@/lib/utils"
import { Avatar } from "../community-avatar"
import { CallTranscript } from "./call-transcript"

function formatDuration(seconds: number) {
  const pad = (value: number) => String(value).padStart(2, "0")
  const hours = Math.floor(seconds / 3600)
  const rest = `${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`
  return hours > 0 ? `${hours}:${rest}` : rest
}

const noChats: readonly CallChat[] = []
const errorKeys = { denied: "call.micDenied", network: "call.speechNetwork", unavailable: "call.speechUnavailable" } as const
const controlSize = "size-11 shrink-0 rounded-full [&_svg]:size-5"
const smallControl = "size-11 shrink-0 rounded-full sm:size-8"

/** A window over the pages. They stay usable, and it can be moved or made small. Alook speaks in it, and the bot of the call gets what Alook passes on. Without Alook it is the bot that speaks. */
export function BotCallDialog({ dm, mode, messages, startSeq, sideChats = noChats, small, onSmall, onSend, onOpenChat, onEnd }: {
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
  onOpenChat: (bot: string) => void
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
  const { state, isAway, setMuted, interrupt, say, retryListening } = useBotCall({ botUserId: dm.userId, botName: dm.name, history, replies, chats, waitingForCamera, capture, recentFrames, view, subscribeView, sendMessage: onSend })
  const speaking = state.phase === "speaking"
  const working = (state.tasks ?? []).filter(({ done }) => !done)
  const voice = state.direct ? dm.name : t("call.assistant")
  const speechError = state.error === "unavailable" && getNativeDesktopPlatform() === "macos"
    ? t("call.checkDictation")
    : state.error && t(errorKeys[state.error])
  const canShareScreen = hoverCapable && typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getDisplayMedia)
  const cameraOn = source === "camera" || waitingForCamera
  const status = waitingForCamera ? t("call.startingCamera")
    : speaking ? t(state.duplex ? "call.speakingDuplex" : "call.speaking", { name: voice })
    : state.waiting && !state.quick ? t(!state.direct || isWorking ? "call.waiting" : isAway ? "call.away" : "call.sent", { name: voice })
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

  const shareFailed = failed && t(failed === "screen" ? "call.screenFailed" : "call.cameraFailed")
  const notSent = state.sendFailed && t("call.sendFailed")
  const problem = small && (speechError || notSent || shareFailed)
  const took = (since: number) => formatDuration(state.seconds - since)
  const stageOf = ({ stage }: PassedTask) => t(`call.stage.${stage ?? "sent"}`)
  const second = problem || (small && state.phase === "listening" && working[0] ? t("call.taskOpen", { name: working[0].bot.name, stage: stageOf(working[0]), time: took(working[0].since) }) : status)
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
          "pointer-events-auto flex max-h-full max-w-full flex-col gap-2 overflow-hidden rounded-xl bg-popover p-2 text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/10 outline-none",
          small ? "w-80" : "h-144 w-96 max-sm:size-full",
        )}
        data-testid="bot-call"
        data-phase={state.phase}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || small) return
          event.stopPropagation()
          onSmall(true)
        }}
      >
        <header {...handle} className="flex min-w-0 shrink-0 cursor-grab touch-none items-center gap-2 select-none active:cursor-grabbing">
          <span className={cn("shrink-0", state.direct ? "rounded-full" : "rounded-lg", speaking && "ring-2 ring-ring/50 motion-safe:animate-pulse")}>
            {state.direct ? <Avatar label={dm.avatar} seed={dm.userId} size={32} ringColor="var(--popover)" /> : <AlookLogoMark className="size-8" />}
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex min-w-0 items-center gap-2">
              <h2 id={titleId} className="truncate font-heading text-base leading-snug font-medium">{voice}</h2>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums" aria-label={t("call.duration")} role="timer">{formatDuration(state.seconds)}</span>
            </div>
            <p role={problem ? "alert" : "status"} className={cn("truncate text-xs", problem ? "text-destructive" : "text-muted-foreground")}>{second}</p>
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

        <div className={cn("relative shrink-0 overflow-hidden rounded-lg bg-muted", !source ? "hidden" : small ? "h-32" : "h-2/5")}>
          <video
            ref={attach}
            autoPlay
            muted
            playsInline
            aria-label={t(source === "screen" ? "call.screenPreview" : "call.cameraPreview")}
            className={cn("absolute inset-0 size-full object-contain", source === "camera" && facing === "user" && "-scale-x-100")}
          />
        </div>

        {!small && <>
          {source && <p className="shrink-0 px-2 text-xs text-muted-foreground">{t("call.pictureHint")}</p>}
          {state.lines.length > 0 || state.hearing ? (
            <CallTranscript lines={state.lines} hearing={state.hearing} voice={voice} onOpenChat={onOpenChat} />
          ) : (
            <div className="flex min-h-0 flex-1 flex-col justify-center gap-2 overflow-hidden p-4 text-center text-pretty">
              {state.phase !== "connecting" && state.phase !== "typing" && <>
                <p className="text-base">{t("call.hint")}</p>
                <p className="text-muted-foreground">{t(state.direct ? "call.hintDirect" : "call.hintAlook", { name: dm.name })}</p>
              </>}
            </div>
          )}

          {working.length > 0 && (
            <div className="shrink-0 border-t pt-2">
              <ScrollArea viewportClassName="max-h-24" contentClassName="px-2">
                <ul className="flex flex-col gap-2" aria-label={t("call.tasks")}>
                  {working.map((task) => {
                    const { id, bot, text, since, stage } = task
                    return (
                    <li key={id} className="flex min-w-0 items-center gap-2 text-xs">
                      <Avatar label={bot.name.slice(0, 1)} seed={bot.id} size={20} ringColor="var(--popover)" />
                      <span className="max-w-24 shrink-0 truncate font-medium">{bot.name}</span>
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">{text}</span>
                      <span className={cn("shrink-0", stage === "away" ? "text-destructive" : "text-muted-foreground")}>{stageOf(task)}</span>
                      <span className="shrink-0 text-muted-foreground tabular-nums">{took(since)}</span>
                    </li>
                    )
                  })}
                </ul>
              </ScrollArea>
            </div>
          )}
          {shareFailed && <p role="alert" className="shrink-0 px-2 text-destructive">{shareFailed}</p>}
          {notSent && <p role="alert" className="shrink-0 px-2 text-destructive">{notSent}</p>}
          {speechError && (
            <div className="flex shrink-0 items-center gap-2 px-2">
              <p role="alert" className="min-w-0 flex-1 text-destructive">{speechError}</p>
              <Button type="button" variant="outline" className="max-sm:min-h-11" onClick={retryListening}>{t("call.retryMic")}</Button>
            </div>
          )}

          {state.phase === "typing" && (
            <form className="flex shrink-0 items-center gap-2" onSubmit={submit}>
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

          <div className="flex shrink-0 items-center gap-2">
            {microphone}
            <IconButton
              type="button"
              variant={cameraOn ? "default" : "secondary"}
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
            {speaking && (
              <IconButton type="button" variant="outline" className={controlSize} tooltip={t("call.interrupt")} onClick={interrupt}>
                <Hand aria-hidden="true" />
              </IconButton>
            )}
            <Button type="button" variant="destructive" className="ml-auto h-11 rounded-full px-4" onClick={onEnd}>
              <PhoneOff aria-hidden="true" />
              {t("call.end")}
            </Button>
          </div>
        </>}
      </div>
    </div>
  )
}
