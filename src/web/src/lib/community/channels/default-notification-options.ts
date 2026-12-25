import {
  normalizeNotifLevel,
  notifLevelDisplay,
  resolveEffectiveNotificationLevelWithSource,
  type ChannelDefaultNotificationLevel,
  type NotifLevel,
  type NotificationLevelValue,
  type ServerDefaultNotificationLevel,
} from "@alook/shared"
import { translate, type TranslateFn } from "@/lib/i18n/translate"
import type { MessageKey } from "@/lib/i18n/messages/en"

export const CHANNEL_DEFAULT_NOTIFICATION_INHERIT = "__inherit__" as const

const SHORT_LABEL = {
  all: "app.notif.all.short",
  mentions: "app.notif.mentions.short",
  nothing: "app.notif.nothing.short",
} as const satisfies Record<NotificationLevelValue, MessageKey>
const DISPLAY_LABEL = {
  all: "app.notif.all",
  mentions: "app.notif.mentions",
  nothing: "app.notif.nothing.short",
} as const satisfies Record<NotificationLevelValue, MessageKey>
const SOURCE_HINT = {
  channel_default: "app.notif.source.channel",
  parent_default: "app.notif.source.parentDefault",
  user_parent: "app.notif.source.parentOverride",
  user_server: "app.notif.source.serverOverride",
  server_default: "app.notif.serverDefaultWith",
  default: "app.notif.serverDefaultWith",
  user_channel: "app.notif.serverDefaultWith",
} as const satisfies Record<string, MessageKey>

/** Menu copy for `NOTIF_LEVELS`; its `label`/`hint` in shared are the English source. */
export const NOTIF_LEVEL_COPY = {
  all: { label: "app.notif.menu.all", hint: "app.notif.menu.allHint" },
  mentions: { label: "app.notif.menu.mentions", hint: "app.notif.menu.mentionsHint" },
  nothing: { label: "app.notif.menu.nothing", hint: "app.notif.menu.nothingHint" },
} as const satisfies Record<NotificationLevelValue, { label: MessageKey; hint: MessageKey }>

export const serverDefaultNotificationLabel = (level?: ServerDefaultNotificationLevel | null, t: TranslateFn = translate) =>
  t(DISPLAY_LABEL[level ?? "all"])

export const fromChannelDefaultNotificationSelectValue = (value: string): ChannelDefaultNotificationLevel | null =>
  value === "all" || value === "mentions" || value === "nothing" ? value : null

export function getChannelDefaultNotificationOptions(serverDefault?: ServerDefaultNotificationLevel | null, t: TranslateFn = translate) {
  const s: ServerDefaultNotificationLevel = serverDefault ?? "all"
  return [
    { value: CHANNEL_DEFAULT_NOTIFICATION_INHERIT, label: t("app.notif.serverDefaultWith", { level: t(SHORT_LABEL[s]) }), shortLabel: t("app.notif.serverDefault"), desc: t("app.notif.inherits", { level: t(DISPLAY_LABEL[s]) }) },
    { value: "all" as const, label: t("app.notif.all"), shortLabel: t("app.notif.all.short"), desc: t("app.notif.allDesc") },
    { value: "mentions" as const, label: t("app.notif.mentions"), shortLabel: t("app.notif.mentions.short"), desc: t("app.notif.mentionsDesc") },
    { value: "nothing" as const, label: t("app.notif.nothing.short"), shortLabel: t("app.notif.nothing.short"), desc: t("app.notif.nothingDesc") },
  ]
}

const optLevel = (level?: string | null): NotificationLevelValue | null => (level ? normalizeNotifLevel(level) : null)

export function resolveChannelInheritedNotification(input: {
  userParentLevel?: string | null
  userServerLevel?: string | null
  channelDefaultLevel?: ChannelDefaultNotificationLevel | null
  parentDefaultLevel?: ChannelDefaultNotificationLevel | null
  serverDefaultLevel?: ServerDefaultNotificationLevel | null
}) {
  const res = resolveEffectiveNotificationLevelWithSource({
    userChannelLevel: null,
    userParentLevel: optLevel(input.userParentLevel),
    userServerLevel: optLevel(input.userServerLevel),
    channelDefaultLevel: input.channelDefaultLevel ?? null,
    parentDefaultLevel: input.parentDefaultLevel ?? null,
    serverDefaultLevel: input.serverDefaultLevel ?? null,
  })
  return {
    level: notifLevelDisplay(res.level) as NotifLevel,
    value: res.level,
    source: res.source,
    defaultHint: translate(SOURCE_HINT[res.source], { level: translate(SHORT_LABEL[res.level]) }),
  }
}
