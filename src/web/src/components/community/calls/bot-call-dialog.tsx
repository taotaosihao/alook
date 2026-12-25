"use client"

import { useMemo, useState, type SubmitEvent } from "react"
import { Hand, Mic, MicOff, MonitorUp, PhoneOff, SwitchCamera, Video, VideoOff } from "lucide-react"
import { ArrowUp } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { IconButton } from "@/components/ui/icon-button"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { CALL_QUICK_MAX_TEXT } from "@alook/shared/call-quick"
import { useBotWorkingBadgeState } from "@/hooks/community/use-bot-clones"
import { useBotCall } from "@/hooks/community/use-bot-call"
import { useCallCamera } from "@/hooks/community/use-call-camera"
import { useHoverCapable } from "@/hooks/use-hover-capable"
import type { DM } from "@/lib/community/models/people"
import type { Msg, SendAttachment } from "@/lib/community/models/message"
import { useT } from "@/lib/i18n"
import { cn } from "@/lib/utils"
import { Avatar } from "../community-avatar"

export type CallMode = "voice" | "video"

type CallMessage = Pick<Msg, "id" | "authorId" | "content" | "seq">

function formatDuration(seconds: number) {
  const pad = (value: number) => String(value).padStart(2, "0")
  const hours = Math.floor(seconds / 3600)
  const rest = `${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`
  return hours > 0 ? `${hours}:${rest}` : rest
}

const errorKeys = { denied: "call.micDenied", network: "call.speechNetwork", unavailable: "call.speechUnavailable" } as const
const controlSize = "size-14 rounded-full [&_svg]:size-5"

export function BotCallDialog({ dm, mode, messages, startSeq, onSend, onEnd }: {
  dm: DM
  mode: CallMode
  messages: readonly CallMessage[]
  /** Replies up to here were in the chat before the call. */
  startSeq: number
  onSend: (content: string, attachments: SendAttachment[] | undefined) => Promise<boolean>
  onEnd: () => void
}) {
  const t = useT()
  const hoverCapable = useHoverCapable()
  const { source, facing, failed, attach, capture, recentFrames, view, start, stop, flip } = useCallCamera(mode === "video")
  const [draft, setDraft] = useState("")
  const needsChat = t("call.needsChat")
  const replies = useMemo(() => messages
    .filter((message) => message.authorId === dm.userId && (message.seq ?? 0) > startSeq)
    .map((message) => ({ id: message.id, text: message.content?.trim() || needsChat })), [dm.userId, messages, needsChat, startSeq])
  const history = useMemo(() => messages
    .filter((message) => (message.seq ?? 0) <= startSeq && message.content?.trim())
    .slice(-6)
    .map((message) => ({ role: message.authorId === dm.userId ? "assistant" as const : "user" as const, text: message.content!.trim().slice(0, CALL_QUICK_MAX_TEXT) })), [dm.userId, messages, startSeq])
  const { isWorking } = useBotWorkingBadgeState(dm.userId)
  const { state, setMuted, interrupt, say, retryListening } = useBotCall({ botUserId: dm.userId, history, replies, capture, recentFrames, view, sendMessage: onSend })
  const speaking = state.phase === "speaking"
  const canShareScreen = hoverCapable && typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getDisplayMedia)
  const status = speaking ? t(state.duplex ? "call.speakingDuplex" : "call.speaking", { name: dm.name })
    : state.waiting && !state.quick ? t("call.waiting", { name: dm.name })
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

  return (
    <Dialog open disablePointerDismissal onOpenChange={(open, details) => { if (!open && details.reason !== "swipe") onEnd() }}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[calc(100dvh-2rem)] min-h-[min(36rem,calc(100dvh-2rem))] flex-col gap-4 sm:max-w-md"
        data-testid="bot-call"
        data-phase={state.phase}
      >
        <header className="flex min-w-0 items-baseline justify-between gap-4">
          <DialogTitle className="truncate">{dm.name}</DialogTitle>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground" aria-label={t("call.duration")} role="timer">{formatDuration(state.seconds)}</span>
        </header>
        <DialogDescription className="sr-only">{t("call.description", { name: dm.name })}</DialogDescription>

        <div className="relative flex min-h-48 flex-1 items-center justify-center overflow-hidden rounded-xl bg-muted">
          <video
            ref={attach}
            autoPlay
            muted
            playsInline
            aria-label={t(source === "screen" ? "call.screenPreview" : "call.cameraPreview")}
            className={cn("absolute inset-0 size-full object-contain", !source && "hidden", source === "camera" && facing === "user" && "-scale-x-100")}
          />
          <div className={cn("rounded-full", source && "absolute right-3 bottom-3", speaking && "ring-4 ring-ring/50 motion-safe:animate-pulse")}>
            <Avatar label={dm.avatar} seed={dm.userId} size={source ? 48 : 96} ringColor="var(--muted)" />
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-2">
          <p role="status" className="text-center text-sm font-medium">{status}</p>
          {(state.hearing || state.said) && (
            <p className="line-clamp-2 text-center text-sm text-muted-foreground" data-testid="bot-call-said">{state.hearing || state.said}</p>
          )}
          {(state.quick || state.reply) && (
            <ScrollArea className="max-h-36 rounded-lg bg-muted">
              <div className="flex flex-col gap-2 p-3 text-sm whitespace-pre-wrap">
                {state.quick && <p className={cn(state.reply && "text-muted-foreground")} data-testid="bot-call-quick">{state.quick}</p>}
                {state.reply && <p data-testid="bot-call-reply">{state.reply}</p>}
              </div>
            </ScrollArea>
          )}
          {source && <p className="text-center text-xs text-muted-foreground">{t("call.pictureHint")}</p>}
          {failed && <p role="alert" className="text-center text-sm text-destructive">{t(failed === "screen" ? "call.screenFailed" : "call.cameraFailed")}</p>}
          {state.sendFailed && <p role="alert" className="text-center text-sm text-destructive">{t("call.sendFailed")}</p>}
          {state.error && (
            <div className="flex flex-wrap items-center justify-center gap-2">
              <p role="alert" className="text-center text-sm text-destructive">{t(errorKeys[state.error])}</p>
              <Button type="button" variant="outline" className="max-sm:min-h-11" onClick={retryListening}>{t("call.retryMic")}</Button>
            </div>
          )}
        </div>

        {state.phase === "typing" && (
          <form className="flex items-center gap-2" onSubmit={submit}>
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

        <div className="flex flex-wrap items-center justify-center gap-3">
          {speaking ? (
            <IconButton type="button" variant="secondary" className={controlSize} tooltip={t("call.interrupt")} onClick={interrupt}>
              <Hand aria-hidden="true" />
            </IconButton>
          ) : (
            <IconButton
              type="button"
              variant={state.muted ? "default" : "secondary"}
              className={controlSize}
              tooltip={t(state.muted ? "call.unmute" : "call.mute")}
              aria-pressed={state.muted}
              disabled={state.error !== null}
              onClick={() => setMuted(!state.muted)}
            >
              {state.muted ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}
            </IconButton>
          )}
          <IconButton
            type="button"
            variant="secondary"
            className={controlSize}
            tooltip={t(source === "camera" ? "call.cameraOff" : "call.cameraOn")}
            onClick={() => { if (source === "camera") stop(); else void start("camera") }}
          >
            {source === "camera" ? <Video aria-hidden="true" /> : <VideoOff aria-hidden="true" />}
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
          <IconButton type="button" variant="destructive" className={controlSize} tooltip={t("call.end")} onClick={onEnd}>
            <PhoneOff aria-hidden="true" />
          </IconButton>
        </div>
      </DialogContent>
    </Dialog>
  )
}
