import type { ReactNode } from "react"
import { Phone, Video } from "lucide-react"
import { AtSign, Bell, BellOff, RotateCcw } from "@/components/icons/lucide";
import { NOTIF_LEVELS, type NotifLevel } from "@alook/shared"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { IconButton } from "@/components/ui/icon-button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useHoverCapable } from "@/hooks/use-hover-capable"
import { Avatar } from "../../community-avatar"
import { BotWorkingBadge } from "../../social/bot-working-badge"
import type { DM } from "@/lib/community/models/people"
import { useT } from "@/lib/i18n"
import type { CallMode } from "../../calls/bot-call-dialog"
import { tid } from "@/lib/community/testids"
import { MessageHeader, MessageHeaderMobileBack, MessageHeaderTitlePlaceholder, type MessageHeaderTitleState } from "../message-header"
import { NOTIF_LEVEL_COPY } from "@/lib/community/channels/default-notification-options"

export function DmHeader({ dm, onBack, titleAs: Title = "h1", titleState = "ready", notifLevel, onSetNotifLevel, onRetryIdentity, retryingIdentity, onCall, meeting }: {
  dm: DM
  /** Present only for a bot that can be messaged. */
  onCall?: (mode: CallMode) => void
  meeting?: ReactNode
  onBack?: () => void
  titleAs?: "h1" | "div"
  titleState?: MessageHeaderTitleState
  notifLevel?: NotifLevel
  onSetNotifLevel?: (level: NotifLevel) => void
  onRetryIdentity?: () => void
  retryingIdentity?: boolean
}) {
  const t = useT()
  return (
    <MessageHeader
      testId={tid.dmHeader}
      leading={onBack ? <MessageHeaderMobileBack onNavigate={onBack} /> : undefined}
      identityClassName="gap-2"
      identity={(
        <>
          <Avatar label={dm.avatar} seed={dm.userId} size={24} presence={dm.status} />
          {titleState === "ready" ? (
            <>
              <Title data-testid={tid.dmHeaderTitle} className="min-w-0 truncate font-heading text-base font-medium leading-snug tracking-tight">
                {dm.name}
                {dm.discriminator && (
                  <span className="ml-1 text-xs font-normal tracking-wide text-muted-foreground">
                    #{dm.discriminator}
                  </span>
                )}
              </Title>
              {dm.kind !== "group_dm" && dm.peerKind !== "human" && dm.userId && (
                <BotWorkingBadge userId={dm.userId} authorName={dm.name} />
              )}
            </>
          ) : <MessageHeaderTitlePlaceholder state={titleState} />}
        </>
      )}
      actions={onRetryIdentity || notifLevel || onCall ? <>
        {onCall && <>
          <IconButton variant="ghost" size="icon-sm" className="size-11 sm:size-7" tooltip={t("call.voice")} onClick={() => onCall("voice")}><Phone className="size-4" /></IconButton>
          <IconButton variant="ghost" size="icon-sm" className="size-11 sm:size-7" tooltip={t("call.video")} onClick={() => onCall("video")}><Video className="size-4" /></IconButton>
          {meeting}
        </>}
        {onRetryIdentity && <RetryRecipient onRetry={onRetryIdentity} retrying={retryingIdentity} />}
        {notifLevel && <DmNotifDropdown level={notifLevel} onSetLevel={onSetNotifLevel} />}</> : undefined}
    />
  )
}

function RetryRecipient({ onRetry, retrying }: { onRetry: () => void; retrying?: boolean }) {
  const t = useT()
  return <IconButton variant="ghost" size="icon-sm" className="size-11 sm:size-7" tooltip={t("chat.dm.retryRecipient")} disabled={retrying}
    onClick={onRetry}><RotateCcw className="size-4" /></IconButton>
}

const DM_NOTIF_OPTIONS = NOTIF_LEVELS.filter((option) => option.value !== "mentions")
const DM_LEGACY_MENTIONS_LEVEL: NotifLevel = NOTIF_LEVELS.find((option) => option.value === "mentions")!.display

function DmNotifDropdown({ level, onSetLevel }: { level: NotifLevel; onSetLevel?: (level: NotifLevel) => void }) {
  const t = useT()
  const hoverCapable = useHoverCapable()
  const muted = level === "Nothing"
  const legacyMentions = level === DM_LEGACY_MENTIONS_LEVEL
  const notifState = muted ? "muted" : legacyMentions ? "mentions" : "all"
  const tooltipLabel = muted
    ? t("chat.dm.notifMuted")
    : legacyMentions
      ? t("chat.dm.notifReplies")
      : t("chat.dm.notifAll")
  const triggerButton = (
    <Button
      variant="ghost"
      size="icon-sm"
      data-notif-state={notifState}
      className={muted ? "text-destructive" : legacyMentions ? "text-foreground" : "text-muted-foreground hover:text-foreground"}
      aria-label={t("chat.dm.notif")}
    />
  )
  const triggerIcon = muted ? (
    <BellOff className="size-4" />
  ) : legacyMentions ? (
    <span className="relative inline-flex items-center justify-center">
      <Bell className="size-4" />
      <span
        aria-hidden="true"
        data-notif-indicator="mentions"
        className="pointer-events-none absolute -right-1.5 -bottom-1 flex size-3.5 items-center justify-center rounded-full bg-background text-primary ring-1 ring-border/80"
      >
        <AtSign className="size-2.5" />
      </span>
    </span>
  ) : (
    <Bell className="size-4" />
  )
  return (
    <DropdownMenu>
      {hoverCapable ? (
        <Tooltip>
          <DropdownMenuTrigger render={<TooltipTrigger render={triggerButton} />}>
            {triggerIcon}
          </DropdownMenuTrigger>
          <TooltipContent>{tooltipLabel}</TooltipContent>
        </Tooltip>
      ) : (
        <DropdownMenuTrigger render={triggerButton}>
          {triggerIcon}
        </DropdownMenuTrigger>
      )}
      <DropdownMenuContent align="end" className="w-60">
        {legacyMentions && (
          <div className="px-2 py-1.5 text-xs text-muted-foreground">
            {t("chat.dm.notifLegacy")}
          </div>
        )}
        <DropdownMenuRadioGroup
          value={level}
          onValueChange={(next) => onSetLevel?.(next as NotifLevel)}
        >
          {DM_NOTIF_OPTIONS.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.display} closeOnClick>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-sm">{t(NOTIF_LEVEL_COPY[option.value].label)}</span>
                <span className="text-xs text-muted-foreground">{t(NOTIF_LEVEL_COPY[option.value].hint)}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function DmHeaderSkeleton({ onBack, onRetryIdentity, retryingIdentity, titleState = "pending" }: { onBack?: () => void; onRetryIdentity?: () => void; retryingIdentity?: boolean; titleState?: Exclude<MessageHeaderTitleState, "ready"> }) {
  return (
    <MessageHeader
      leading={onBack && onRetryIdentity ? <MessageHeaderMobileBack onNavigate={onBack} /> : onBack ? (
        <div data-slot="loading-mobile-leading" aria-hidden className="-ml-3 grid size-11 shrink-0 place-items-center sm:hidden">
          <Skeleton className="size-6 rounded-md" />
        </div>
      ) : undefined}
      identityClassName="gap-2"
      identity={(
        <>
          <Skeleton className="size-6 rounded-full" />
          <MessageHeaderTitlePlaceholder state={titleState} />
        </>
      )}
      actions={onRetryIdentity ? <RetryRecipient onRetry={onRetryIdentity} retrying={retryingIdentity} /> : <Skeleton className="size-7 rounded-md" />}
    />
  )
}
