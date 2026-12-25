import type { ChannelBotDefaultPermission } from "@alook/shared"
import type { MessageKey } from "@/lib/i18n"

export const CHANNEL_BOT_PERMISSION_OPTIONS: {
  value: ChannelBotDefaultPermission
  label: string
  labelKey: MessageKey
  desc: string
  descKey: MessageKey
}[] = [
  { value: "write", label: "Can read & write", labelKey: "app.botPermission.write", desc: "Server bots can read and post here", descKey: "app.botPermission.writeDesc" },
  { value: "read", label: "Read-only", labelKey: "app.botPermission.read", desc: "Bots can read and wake on @mention", descKey: "app.botPermission.readDesc" },
  { value: "none", label: "No access", labelKey: "app.botPermission.none", desc: "Hidden from bots unless granted access", descKey: "app.botPermission.noneDesc" },
]
