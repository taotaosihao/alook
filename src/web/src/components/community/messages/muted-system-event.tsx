"use client"

import { memo, useMemo, useState, type ReactNode } from "react"
import type React from "react"
import { Phone } from "lucide-react"
import { Brain, CalendarDays, Check, ChevronRight, FileText, InfoIcon, Link2, MessageSquare, MessagesSquare, Pencil, Shield, UserMinus, UserPlus, Users } from "@/components/icons/lucide"
import { AlookLogoMark } from "@/components/brand/alook-logo-mark"
import { WebhookProviderIcon } from "@/components/community/bots/webhook-provider-icon"
import { ChannelRefPill } from "@/components/community/messages/markdown/channel-ref-pill"
import { MentionPill } from "@/components/community/messages/markdown/inline-marks"
import { Avatar } from "../community-avatar"
import { formatMessageTime } from "@/lib/community/format-time"
import { avatarInitial } from "@/lib/community/media/avatar"
import { useCanonicalCommunityIdentity } from "@/lib/community-db/projections"
import { parseChannelRefDestination } from "@/lib/community/messages/channel-ref"
import type { PrivateEventItem, PrivateEventKind, SystemEventIconKind } from "@/lib/community/private-events"
import { BOT_WEBHOOK_PROVIDERS, extractChannelRefsFromText, type BotMemoryUpdatePayload, type BotWebhookProvider } from "@alook/shared"
import { translate, useI18n, useT } from "@/lib/i18n"
import { localizeSystemEventText, localizeWakeEventText } from "@/lib/community/system-event-text"

function renderSystemSummaryWithRefs(summary: string): ReactNode {
  const refs = extractChannelRefsFromText(summary)
  if (refs.length === 0) return summary
  let lastEmitted = 0
  let searchCursor = 0
  let hasRef = false
  const parts: ReactNode[] = []
  for (const token of refs) {
    const index = summary.indexOf(token, searchCursor)
    if (index < 0) continue
    searchCursor = index + token.length
    if (!parseChannelRefDestination(token)) continue
    hasRef = true
    if (index > lastEmitted) {
      parts.push(summary.slice(lastEmitted, index))
    }
    parts.push(<ChannelRefPill key={`${index}:${token}`}>{token}</ChannelRefPill>)
    lastEmitted = searchCursor
  }
  if (!hasRef) return summary
  if (lastEmitted < summary.length) parts.push(summary.slice(lastEmitted))
  return parts
}

const KNOWN_WEBHOOK_PROVIDERS = new Set<string>(BOT_WEBHOOK_PROVIDERS)

function isKnownWebhookProvider(value: string | undefined): value is BotWebhookProvider {
  return Boolean(value && KNOWN_WEBHOOK_PROVIDERS.has(value))
}

function PrivateEventIcon({
  eventKind,
  provider,
  systemIcon,
}: {
  eventKind: PrivateEventKind
  provider?: string
  systemIcon?: SystemEventIconKind
}) {
  if (isKnownWebhookProvider(provider)) {
    return (
      <span
        data-private-event-provider={provider}
        className="inline-flex shrink-0 text-foreground/80 opacity-55"
      >
        <WebhookProviderIcon provider={provider} className="size-3.5 shrink-0" />
      </span>
    )
  }
  if (eventKind === "schedule") {
    return <CalendarDays className="size-3.5 shrink-0 text-muted-foreground/65" />
  }
  if (eventKind === "webhook") {
    return <Link2 className="size-3.5 shrink-0 text-muted-foreground/65" />
  }
  if (eventKind === "im") {
    return <MessageSquare className="size-3.5 shrink-0 text-muted-foreground/65" />
  }
  if (systemIcon === "alook-dm") {
    return (
      <span
        data-private-event-provider="alook"
        className="inline-flex shrink-0"
      >
        <AlookLogoMark characterOnly className="size-3.5 shrink-0" />
      </span>
    )
  }
  if (systemIcon === "thread") {
    return <MessagesSquare className="size-3.5 shrink-0 text-muted-foreground/65" />
  }
  if (systemIcon === "users") {
    return <Users className="size-3.5 shrink-0 text-muted-foreground/65" />
  }
  if (systemIcon === "user-plus") {
    return <UserPlus className="size-3.5 shrink-0 text-muted-foreground/65" />
  }
  if (systemIcon === "user-minus") {
    return <UserMinus className="size-3.5 shrink-0 text-muted-foreground/65" />
  }
  if (systemIcon === "pencil") {
    return <Pencil className="size-3.5 shrink-0 text-muted-foreground/65" />
  }
  if (systemIcon === "message") {
    return <MessageSquare className="size-3.5 shrink-0 text-muted-foreground/65" />
  }
  if (systemIcon === "check") {
    return <Check className="size-3.5 shrink-0 text-muted-foreground/65" />
  }
  if (systemIcon === "memory") {
    return <Brain className="size-3.5 shrink-0 text-muted-foreground/65" />
  }
  if (systemIcon === "call") {
    return <Phone className="size-3.5 shrink-0 text-muted-foreground/65" />
  }
  return <InfoIcon className="size-3.5 shrink-0 text-muted-foreground/65" />
}

function gutterClassName(avatarSize: number): string {
  return avatarSize === 32 ? "h-5 w-8 shrink-0" : "h-5 w-10 shrink-0"
}

function gutterStyle(avatarSize: number): { width: number } | undefined {
  return avatarSize !== 40 && avatarSize !== 32 ? { width: avatarSize } : undefined
}

function stripLeadingMarkdownBullet(text: string): string {
  return text.replace(/^(?:[-*•]\s+)/, "").trim()
}

const EXPERIENCE_OP_LABELS = { added: "chat.memory.opAdded", modified: "chat.memory.opModified", deleted: "chat.memory.opDeleted" } as const
const NOTE_TITLE_LOWER_WORDS = new Set(["a", "an", "and", "as", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to", "with"])
const NOTE_TITLE_ACRONYMS = new Set(["ai", "api", "ci", "cli", "css", "db", "dm", "e2e", "html", "ia", "id", "js", "json", "os", "pr", "qa", "seo", "sql", "ssot", "ts", "ui", "url", "ux", "ws"])
const NOTE_TITLE_IRREGULAR: Record<string, string> = { dms: "DMs", ids: "IDs", ios: "iOS", prs: "PRs", uiux: "UI/UX" }

function formatMemoryNoteTitle(rawPath: string): string {
  const words = rawPath
    .trim()
    .replace(/^\/+/, "")
    .replace(/^experiences\//i, "")
    .replace(/\.md$/i, "")
    .split(/[-_/\s]+/)
    .filter(Boolean)
  if (words.length === 0) return translate("chat.memory.noteFallback")
  return words
    .map((word, index) => {
      const lower = word.toLowerCase()
      if (NOTE_TITLE_IRREGULAR[lower]) return NOTE_TITLE_IRREGULAR[lower]
      if (NOTE_TITLE_ACRONYMS.has(lower)) return lower.toUpperCase()
      if (index > 0 && NOTE_TITLE_LOWER_WORDS.has(lower)) return lower
      return `${lower[0]!.toUpperCase()}${lower.slice(1)}`
    })
    .join(" ")
}
const INLINE_EDITORIAL_TOKEN_RE = /(\*\*(?!\s)(?:[^*]|\*(?!\*))+?\*\*|`[^`]+`)/g

function stripInlineEditorialMarkers(text: string): string {
  return text.replace(INLINE_EDITORIAL_TOKEN_RE, (token) =>
    token.startsWith("**") ? token.slice(2, -2) : token.slice(1, -1),
  )
}

function renderInlineEditorialText(text: string, muted = false): ReactNode {
  const parts: ReactNode[] = []
  INLINE_EDITORIAL_TOKEN_RE.lastIndex = 0
  let lastIndex = 0
  let match: RegExpExecArray | null
  let key = 0
  while ((match = INLINE_EDITORIAL_TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIndex) parts.push(text.slice(lastIndex, match.index))
    const token = match[0]
    if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(
        <strong key={key++} className={muted ? "font-medium" : "font-medium text-foreground"}>
          {token.slice(2, -2)}
        </strong>,
      )
    } else if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code key={key++} className="rounded bg-muted/70 px-1 py-0.5 font-mono text-xs">
          {token.slice(1, -1)}
        </code>,
      )
    }
    lastIndex = match.index + token.length
  }
  if (lastIndex === 0) return text
  if (lastIndex < text.length) parts.push(text.slice(lastIndex))
  return parts
}

function formatLineCountDetail(addedLines: number, removedLines: number): string {
  if (addedLines > 0 && removedLines > 0) return translate("chat.memory.addedRemoved", { added: addedLines, removed: removedLines })
  if (addedLines > 0) return translate("chat.memory.addedCount", { count: addedLines })
  if (removedLines > 0) return translate("chat.memory.removedCount", { count: removedLines })
  const total = addedLines + removedLines
  return total === 1 ? translate("chat.memory.line") : translate("chat.memory.lines", { count: total })
}

function MemoryUpdateEditorialBody({
  update,
  hasAvatar,
}: {
  update: BotMemoryUpdatePayload
  hasAvatar: boolean
}) {
  const t = useT()
  const hasSections = !update.piiFiltered && Boolean(update.sections?.length)
  const hasExperiences = Boolean(update.experiences?.length)
  const isEmpty = !update.piiFiltered && !hasSections && !hasExperiences

  return (
    <div
      data-slot="memory-update-editorial-rail"
      className={`mt-1.5 space-y-2.5 border-l border-border/80 pl-3.5 pb-1 text-left ${hasAvatar ? "ml-[7.5px]" : "ml-[6.5px]"}`}
    >
      {update.piiFiltered ? (
        <div data-slot="memory-update-pii-hidden" className="space-y-0.5">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Shield className="size-3.5 shrink-0 text-muted-foreground/70" aria-hidden />
            <span>{t("chat.memory.hidden")}</span>
          </div>
          {update.memoryChanged ? (
            <p className="pl-5 text-xs text-muted-foreground/75">
              {t("chat.memory.detail", { detail: formatLineCountDetail(update.addedLines, update.removedLines) })}
            </p>
          ) : null}
        </div>
      ) : hasSections ? (
        <div className="space-y-2.5">
          {update.sections!.map((section, sectionIndex) => (
            <div key={`${section.section}:${sectionIndex}`} className="space-y-1">
              <div className="wrap-anywhere text-xs font-medium tracking-wide text-muted-foreground/75">
                {section.section}
              </div>
              <ul className="space-y-1">
                {section.changes.map((change, changeIndex) => {
                  const display = stripLeadingMarkdownBullet(change.text) || change.text
                  const isRemoved = change.op === "removed"
                  return (
                    <li
                      key={`${change.op}:${changeIndex}`}
                      data-memory-change-op={change.op}
                      className="flex items-start gap-2 text-xs leading-relaxed"
                    >
                      <span
                        aria-hidden
                        className={
                          isRemoved
                            ? "w-2.5 shrink-0 select-none font-mono text-muted-foreground/45"
                            : "w-2.5 shrink-0 select-none font-mono text-foreground/55"
                        }
                      >
                        {isRemoved ? "−" : "+"}
                      </span>
                      <span
                        title={stripInlineEditorialMarkers(display)}
                        className={
                          isRemoved
                            ? "min-w-0 flex-1 line-clamp-2 wrap-anywhere text-muted-foreground/65 line-through decoration-muted-foreground/35 [&_code]:wrap-anywhere"
                            : "min-w-0 flex-1 line-clamp-2 wrap-anywhere text-foreground/90 [&_code]:wrap-anywhere"
                        }
                      >
                        {renderInlineEditorialText(display, isRemoved)}
                      </span>
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}
        </div>
      ) : null}

      {update.truncated ? (
        <p className="text-xs text-muted-foreground/65">
          {t("chat.memory.truncated")}
        </p>
      ) : isEmpty ? (
        <p className="text-xs text-muted-foreground/65">
          {t("chat.memory.updated")}
        </p>
      ) : null}

      {hasExperiences ? (
        <div data-slot="memory-update-experiences" className="space-y-1">
          <div className="text-xs font-medium tracking-wide text-muted-foreground/75">
            {t("chat.tour.notes")}
          </div>
          <ul className="space-y-1">
            {update.experiences!.map((exp) => {
              const noteTitle = formatMemoryNoteTitle(exp.path)
              return (
                <li
                  key={`${exp.op}:${exp.path}`}
                  className="flex min-w-0 items-center gap-1.5 text-xs"
                >
                  <FileText className="size-3 shrink-0 text-muted-foreground/55" aria-hidden />
                  <span className="min-w-0 truncate text-foreground/85" title={noteTitle}>
                    {noteTitle}
                  </span>
                  <span className="shrink-0 text-muted-foreground/65">{t(EXPERIENCE_OP_LABELS[exp.op])}</span>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

export const MutedSystemEventRow = memo(function MutedSystemEventRow({
  event,
  avatarSize = 40,
  hideActorName = false,
  defaultExpanded = false,
  onOpenProfile,
}: {
  event: PrivateEventItem
  avatarSize?: number
  hideActorName?: boolean
  defaultExpanded?: boolean
  onOpenProfile?: (name: string, e: React.MouseEvent, discriminator?: string) => void
}) {
  const t = useT()
  const { locale } = useI18n()
  const [overrideExpanded, setOverrideExpanded] = useState<boolean | null>(null)
  const expanded = overrideExpanded ?? defaultExpanded
  const canonicalIdentity = useCanonicalCommunityIdentity(event.actorId)
  const dmPeer = event.dmPeer
  const source = (canonicalIdentity?.name?.trim() || event.source.trim())
  const rawSummary = event.summary.trim()
  const summary = dmPeer ? rawSummary : (event.eventKind === "system" ? localizeSystemEventText : localizeWakeEventText)(rawSummary, t)
  const memoryUpdate = event.memoryUpdate
  const callRecord = event.callRecord
  const expandable = Boolean(memoryUpdate || callRecord)
  const showSource = (Boolean(memoryUpdate) || !hideActorName)
    && Boolean(source && (dmPeer || source.toLowerCase() !== rawSummary.toLowerCase()))
  const showMemoryAvatar = Boolean(memoryUpdate && showSource)
  const memorySummary = showMemoryAvatar && summary
    ? `${summary[0]!.toLowerCase()}${summary.slice(1)}`
    : summary
  const dmDirection = dmPeer ? t(dmPeer.direction === "to" ? "chat.event.to" : "chat.event.from") : ""
  const repeatCount = event.repeatCount && event.repeatCount > 1 ? event.repeatCount : null
  const timeLabel = useMemo(
    () => (!memoryUpdate && event.createdAt ? formatMessageTime(event.createdAt) : ""),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- formatMessageTime reads the locale
    [memoryUpdate, event.createdAt, locale],
  )

  return (
    <div
      data-private-system-event={memoryUpdate ? "memory" : callRecord ? "call-record" : event.eventKind}
      data-memory-update-expanded={memoryUpdate && expanded ? "true" : undefined}
      data-call-record-expanded={callRecord && expanded ? "true" : undefined}
      className={
        expandable
          ? "flex min-w-0 select-text items-start gap-2 text-xs text-muted-foreground"
          : "flex h-5 min-w-0 cursor-default select-text items-center gap-2 text-xs text-muted-foreground"
      }
    >
      {avatarSize > 0 ? (
        <span
          aria-hidden
          className={gutterClassName(avatarSize)}
          style={gutterStyle(avatarSize)}
        />
      ) : null}
      {memoryUpdate ? (
        <div className="min-w-0 flex-1">
          <button
            type="button"
            data-slot="memory-update-trigger"
            aria-expanded={expanded}
            onClick={() => setOverrideExpanded((prev) => !(prev ?? defaultExpanded))}
            className="relative -mx-1 flex min-h-5 max-w-full cursor-pointer items-center gap-1.5 rounded-md px-1 text-left text-xs text-muted-foreground transition-colors before:absolute before:-inset-y-2 before:inset-x-0 before:content-[''] hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:before:hidden"
          >
            {showMemoryAvatar ? (
              <span aria-hidden="true" data-slot="memory-update-avatar" className="inline-flex shrink-0">
                <Avatar
                  label={canonicalIdentity?.avatar ?? event.actorAvatar ?? avatarInitial(source)}
                  seed={event.actorId ?? event.actorAvatarSeed ?? source}
                  size={16}
                />
              </span>
            ) : (
              <PrivateEventIcon eventKind={event.eventKind} systemIcon="memory" />
            )}
            <span className="min-w-0 truncate">
              {showSource ? (
                <>
                  <span className="font-medium">{source}</span>{" "}
                </>
              ) : null}
              {memorySummary}
            </span>
            <ChevronRight
              aria-hidden
              className={`size-3 shrink-0 text-muted-foreground/55 transition-transform duration-150 motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`}
            />
          </button>
          {expanded ? <MemoryUpdateEditorialBody update={memoryUpdate} hasAvatar={showMemoryAvatar} /> : null}
        </div>
      ) : callRecord ? (
        <div className="min-w-0 flex-1">
          <button
            type="button"
            data-slot="call-record-trigger"
            aria-expanded={expanded}
            onClick={() => setOverrideExpanded((prev) => !(prev ?? defaultExpanded))}
            className="relative -mx-1 flex min-h-5 max-w-full cursor-pointer items-center gap-1.5 rounded-md px-1 text-left text-xs text-muted-foreground transition-colors before:absolute before:-inset-y-2 before:inset-x-0 before:content-[''] hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:before:hidden"
          >
            <PrivateEventIcon eventKind={event.eventKind} systemIcon="call" />
            <span className="min-w-0 truncate font-medium">
              {t("call.recordSummary", { count: callRecord.length })}
            </span>
            {timeLabel ? (
              <time
                className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground/80"
                suppressHydrationWarning
              >
                {timeLabel}
              </time>
            ) : null}
            <ChevronRight
              aria-hidden
              className={`size-3 shrink-0 text-muted-foreground/55 transition-transform duration-150 motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`}
            />
          </button>
          {expanded ? (
            <div
              data-slot="call-record-body"
              className="mt-1.5 max-w-[65ch] space-y-1.5 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs leading-relaxed"
            >
              {callRecord.map((line, index) => (
                <div key={index} className="min-w-0 wrap-break-word">
                  {line.speaker ? (
                    <span className="font-medium text-foreground/80">
                      {line.speaker}
                      {locale === "zh" ? "：" : ": "}
                    </span>
                  ) : null}
                  <span className="text-muted-foreground">{line.text}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          <PrivateEventIcon eventKind={event.eventKind} provider={event.provider} systemIcon={event.systemIcon} />
          {showSource ? (
            <span className="shrink-0 whitespace-nowrap font-medium text-muted-foreground">{dmPeer ? t("chat.event.dm") : event.eventKind === "system" ? source : localizeWakeEventText(source, t)}</span>
          ) : null}
          {dmPeer ? (
            <span
              className="inline-flex min-w-0 items-center gap-1 overflow-hidden text-muted-foreground"
              title={`${dmDirection} ${dmPeer.fullHandle}${summary ? `: ${summary}` : ""}`}
            >
              <span className="shrink-0">{dmDirection}</span>
              <span className="inline-flex shrink-0 items-center">
                <MentionPill
                  label={dmPeer.fullHandle}
                  canonicalText={dmPeer.fullHandle}
                  onClick={
                    onOpenProfile
                      ? (e) => onOpenProfile(dmPeer.name, e, dmPeer.discriminator)
                      : undefined
                  }
                >
                  @{dmPeer.name}
                </MentionPill>
              </span>
              {summary ? (
                <span className="min-w-0 flex-1 truncate">{summary}</span>
              ) : null}
            </span>
          ) : (
            <span className="min-w-0 truncate text-muted-foreground" title={event.summaryTitle ?? summary}>
              {event.eventKind === "system" ? renderSystemSummaryWithRefs(summary) : summary}
            </span>
          )}
          {repeatCount ? (
            <span
              data-private-event-repeat-count={repeatCount}
              className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground"
            >
              ×{repeatCount}
            </span>
          ) : null}
          {timeLabel ? (
            <time
              className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground"
              suppressHydrationWarning
            >
              {timeLabel}
            </time>
          ) : null}
        </div>
      )}
    </div>
  )
})

export const MutedSystemEventFoldRow = memo(function MutedSystemEventFoldRow({
  count,
  expanded,
  avatarSize = 40,
  groupId,
  memberGroupIds,
  onToggle,
  onToggleGroup,
}: {
  count: number
  expanded: boolean
  avatarSize?: number
  groupId?: string
  memberGroupIds?: readonly string[]
  onToggle?: () => void
  onToggleGroup?: (groupId: string, memberGroupIds?: readonly string[]) => void
}) {
  const t = useT()
  const label = expanded
    ? t(count === 1 ? "chat.event.hideOne" : "chat.event.hideMany", { count })
    : t(count === 1 ? "chat.event.one" : "chat.event.many", { count })

  return (
    <div
      data-private-system-event-fold={expanded ? "expanded" : "collapsed"}
      className="flex h-5 min-w-0 items-center gap-2 text-xs text-muted-foreground"
    >
      {avatarSize > 0 ? (
        <span
          aria-hidden
          className={gutterClassName(avatarSize)}
          style={gutterStyle(avatarSize)}
        />
      ) : null}
      <button
        type="button"
        onClick={() => {
          if (onToggleGroup && groupId !== undefined) onToggleGroup(groupId, memberGroupIds)
          else onToggle?.()
        }}
        aria-expanded={expanded}
        className="-mx-1 flex h-5 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronRight
          className={`size-3.5 shrink-0 text-muted-foreground/65 transition-transform duration-150 ${expanded ? "rotate-90" : ""}`}
        />
        <span className="min-w-0 truncate">{label}</span>
      </button>
    </div>
  )
})
