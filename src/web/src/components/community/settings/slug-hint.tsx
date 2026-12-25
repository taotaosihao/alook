import type { SlugPreview } from "@/lib/community/channels/slug-preview"
import { richMessage } from "@/lib/i18n/rich-message"
import { useT } from "@/lib/i18n"

export function SlugHint({ slug, invalid, changed }: SlugPreview) {
  const t = useT()
  if (invalid) {
    return (
      <p className="mt-1.5 text-xs text-destructive">
        {t("app.settings.slug.invalid")}
      </p>
    )
  }
  if (!changed) return null
  return (
    <p className="mt-1.5 text-xs text-muted-foreground">
      {richMessage(t("app.settings.slug.savedAs"), { name: <span className="font-medium text-foreground">{slug}</span> })}
    </p>
  )
}
