import { translate, type TranslateFn } from "@/lib/i18n"

export type SettingsSection =
  | "overview"
  | "trust"
  | "channels"
  | "members"
  | "invites"
  | "notifications"
  | "bot-privacy"
  | "appearance"

export function serverNotificationActorDescription({
  serverName,
  botName,
}: {
  serverName?: string
  botName?: string | null
}, t: TranslateFn = translate) {
  const scope = serverName ? serverName : t("app.thisServer")
  if (botName) {
    return t("app.settings.notif.botScope", { bot: botName, server: scope })
  }
  return t("app.settings.notif.userScope", { server: scope })
}
