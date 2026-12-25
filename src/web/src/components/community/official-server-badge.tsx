import Image from "next/image"
import { cn } from "@/lib/utils"
import { useT } from "@/lib/i18n"

export function OfficialServerBadge({ official, className }: {
  official?: boolean
  className?: string
}) {
  const t = useT()
  if (!official) return null
  return (
    <Image
      src="/official-server-badge-flat.svg"
      alt={t("chat.misc.official")}
      title={t("chat.misc.official")}
      width={20}
      height={20}
      unoptimized
      draggable={false}
      className={cn("pointer-events-none size-5 shrink-0", className)}
    />
  )
}
