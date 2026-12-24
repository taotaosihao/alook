"use client"

import { Sun, Moon, Monitor } from "@/components/icons/lucide"
import { useTheme } from "next-themes"
import { Button } from "@/components/ui/button"
import { FieldDescription, FieldLegend, FieldSet } from "@/components/ui/field"
import { useHydratedClient } from "@/hooks/use-hydrated-client"
import { useTextScale } from "@/hooks/use-text-scale"
import { useI18n, type LocaleMode, type MessageKey } from "@/lib/i18n"
import type { TextScaleId } from "@/lib/theme/text-scale"
import styles from "./appearance-settings.module.css"

const THEME_OPTIONS = [
  { value: "light", labelKey: "settings.appearance.theme.light", icon: Sun },
  { value: "dark", labelKey: "settings.appearance.theme.dark", icon: Moon },
  { value: "system", labelKey: "settings.appearance.theme.system", icon: Monitor },
] as const

const TEXT_SCALE_LABEL_KEYS: Readonly<Record<TextScaleId, MessageKey>> = {
  compact: "settings.appearance.textSize.compact",
  default: "settings.appearance.textSize.default",
  large: "settings.appearance.textSize.large",
  xlarge: "settings.appearance.textSize.xlarge",
}

const LANGUAGE_OPTIONS: ReadonlyArray<{ value: LocaleMode; labelKey: MessageKey }> = [
  { value: "system", labelKey: "settings.appearance.language.system" },
  { value: "zh", labelKey: "settings.appearance.language.zh" },
  { value: "en", labelKey: "settings.appearance.language.en" },
]

export function AppearanceSettings() {
  const { theme, setTheme } = useTheme()
  const { scaleId, setScaleId, options: textScaleOptions } = useTextScale()
  const { mode: localeMode, setMode: setLocaleMode, t } = useI18n()
  const mounted = useHydratedClient()
  const active = mounted ? (theme ?? "system") : undefined

  return (
    <div className="flex flex-col gap-6">
      <FieldSet className="min-w-0 gap-2">
        <FieldLegend variant="label" className="mb-1.5 text-xs font-normal text-muted-foreground">
          {t("settings.appearance.theme")}
        </FieldLegend>
        <div className={styles.switch}>
          {THEME_OPTIONS.map(({ value, labelKey, icon: Icon }) => (
            <Button
              key={value}
              variant={active === value ? "secondary" : "ghost"}
              onClick={() => setTheme(value)}
              aria-pressed={active === value}
            >
              <Icon aria-hidden="true" className="size-4" />{t(labelKey)}
            </Button>
          ))}
        </div>
      </FieldSet>
      <FieldSet className="min-w-0 gap-2">
        <FieldLegend variant="label" className="mb-1.5 text-xs font-normal text-muted-foreground">
          {t("settings.appearance.textSize")}
        </FieldLegend>
        <div className={styles.switch}>
          {textScaleOptions.map((option) => (
            <Button
              key={option.id}
              variant={mounted && scaleId === option.id ? "secondary" : "ghost"}
              onClick={() => setScaleId(option.id)}
              aria-pressed={mounted ? scaleId === option.id : undefined}
            >
              {t(TEXT_SCALE_LABEL_KEYS[option.id])}
            </Button>
          ))}
        </div>
        <FieldDescription className="text-center text-xs">
          {t("settings.appearance.textSizeDesc")}
        </FieldDescription>
      </FieldSet>
      <FieldSet className="min-w-0 gap-2">
        <FieldLegend variant="label" className="mb-1.5 text-xs font-normal text-muted-foreground">
          {t("settings.appearance.language")}
        </FieldLegend>
        <div className={styles.switch}>
          {LANGUAGE_OPTIONS.map(({ value, labelKey }) => (
            <Button
              key={value}
              variant={mounted && localeMode === value ? "secondary" : "ghost"}
              onClick={() => setLocaleMode(value)}
              aria-pressed={mounted ? localeMode === value : undefined}
            >
              {t(labelKey)}
            </Button>
          ))}
        </div>
        <FieldDescription className="text-center text-xs">
          {t("settings.appearance.languageDesc")}
        </FieldDescription>
      </FieldSet>
    </div>
  )
}
