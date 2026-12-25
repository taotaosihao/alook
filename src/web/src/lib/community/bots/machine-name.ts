import { translate } from "@/lib/i18n"

export function machineName(m?: {
  displayName?: string | null
  hostname?: string | null
} | null): string {
  return m?.displayName?.trim() || m?.hostname?.trim() || translate("people.machines.unnamed")
}
