"use client"

import type { CSSProperties } from "react"
import { Check, Eye, Palette } from "@/components/icons/lucide"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent } from "@/components/ui/card"
import { Switch } from "@/components/ui/switch"
import {
  DEFAULT_THEME_PACK_ID,
  THEME_PACKS,
  getThemePack,
  type ThemePackSwatchSpec,
} from "@/lib/theme/registry"
import {
  resolveServerThemePackId,
  setServerThemeOptOut,
  useServerThemeOptOut,
} from "@/lib/theme/theme-scope"
import { preloadThemePack } from "@/lib/theme/theme-styles"
import { cn } from "@/lib/utils"
import styles from "./server-settings-theme.module.css"
import { richMessage } from "@/lib/i18n/rich-message"
import { useT, type MessageKey } from "@/lib/i18n"

const PACK_DESCRIPTION_KEYS: Readonly<Record<string, MessageKey>> = {
  technostalgia: "app.settings.theme.technostalgia",
  shipmas: "app.settings.theme.shipmas",
  "ai-builders": "app.settings.theme.aiBuilders",
}

function ThemePackSwatch({ swatch }: { swatch: ThemePackSwatchSpec }) {
  const vars = {
    "--swatch-bg": swatch.bg,
    "--swatch-border": swatch.border,
    "--swatch-shadow": swatch.shadow ?? "none",
    "--swatch-bar-bg": swatch.barBg,
    "--swatch-bar-border": swatch.barBorder,
    "--swatch-active": swatch.active,
    "--swatch-active-shadow": swatch.activeShadow ?? "none",
    "--swatch-muted": swatch.muted,
    "--swatch-line-primary": swatch.linePrimary,
    "--swatch-line-secondary": swatch.lineSecondary,
    "--swatch-cta": swatch.cta,
    "--swatch-cta-border": swatch.ctaBorder ?? "none",
    "--swatch-cta-shadow": swatch.ctaShadow ?? "none",
    "--swatch-cta-radius": swatch.ctaRadius ?? "3px",
  } as CSSProperties

  return (
    <div aria-hidden="true" className={styles.swatch} style={vars}>
      <div
        className={cn(
          styles.swatchBar,
          swatch.barJustify === "around" ? styles.barAround : styles.barStart,
        )}
      >
        {swatch.dots.map((dot, idx) => (
          <span
            key={idx}
            className={styles.dot}
            style={{
              backgroundColor: dot.color,
              boxShadow: dot.glow,
            }}
          />
        ))}
      </div>
      <div className={styles.swatchBody}>
        <div className={styles.swatchRail}>
          <span className={styles.railActive} />
          <span className={styles.railMuted} />
        </div>
        <div className={styles.swatchLines}>
          <span className={styles.linePrimary} />
          <span className={styles.lineSecondary} />
        </div>
        <span className={styles.cta} />
      </div>
    </div>
  )
}

export function ServerSettingsAdminTheme({
  serverName,
  serverTheme,
  saving = false,
  onUpdateTheme,
}: {
  serverName: string
  serverTheme?: string | null
  saving?: boolean
  onUpdateTheme?: (theme: string | null) => void
}) {
  const t = useT()
  const activePackId = resolveServerThemePackId(serverTheme)
  const packs = THEME_PACKS

  return (
    <div className="space-y-4">
      <p className="text-xs leading-relaxed text-muted-foreground">
        {richMessage(t("app.settings.theme.adminDesc"), { server: <span className="font-medium text-foreground">{serverName}</span> })}
      </p>

      <div
        role="radiogroup"
        aria-label={t("app.settings.theme.aria")}
        className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      >
        {packs.map((pack) => {
          const selected = pack.id === activePackId
          const nextValue = pack.id === DEFAULT_THEME_PACK_ID ? null : pack.id
          return (
            <button
              key={pack.id}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={saving || !onUpdateTheme}
              data-theme-pack-option={pack.id}
              onPointerEnter={() => preloadThemePack(pack.id)}
              onFocus={() => preloadThemePack(pack.id)}
              onClick={() => {
                if (selected || saving) return
                onUpdateTheme?.(nextValue)
              }}
              className={cn(
                "stagger-fade flex flex-col gap-3 rounded-xl border p-3.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60",
                selected
                  ? "border-primary bg-accent/55"
                  : "border-border bg-card hover:bg-accent/35",
              )}
            >
              <ThemePackSwatch swatch={pack.swatch} />
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                    <span>{pack.id === DEFAULT_THEME_PACK_ID ? t("app.settings.theme.default") : pack.label}</span>
                    {pack.supportedModes.length === 1 && (
                      <Badge variant="outline" className="px-1.5 py-0 text-xs">
                        {pack.supportedModes[0] === "dark" ? t("settings.appearance.theme.dark") : t("settings.appearance.theme.light")}
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {pack.id === DEFAULT_THEME_PACK_ID
                      ? t("app.settings.theme.follows")
                      : PACK_DESCRIPTION_KEYS[pack.id] ? t(PACK_DESCRIPTION_KEYS[pack.id]) : pack.description}
                  </p>
                </div>
                {selected && (
                  <span
                    aria-hidden="true"
                    className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"
                  >
                    <Check className="size-3" />
                  </span>
                )}
              </div>
            </button>
          )
        })}
      </div>

      <Card size="sm" className="bg-muted/35">
        <CardContent className="flex items-start gap-2.5 text-xs leading-relaxed text-muted-foreground">
          <Palette className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {t("app.settings.theme.membersNote")}
          </span>
        </CardContent>
      </Card>
    </div>
  )
}

export function ServerSettingsPersonalAppearance({
  serverId,
  serverName,
  serverTheme,
}: {
  serverId: string
  serverName: string
  serverTheme?: string | null
}) {
  const t = useT()
  const optedOut = useServerThemeOptOut(serverId)
  const serverPackId = resolveServerThemePackId(serverTheme)
  const serverPack = getThemePack(serverPackId)
  const hasCustomServerTheme = serverPackId !== DEFAULT_THEME_PACK_ID

  return (
    <div className="space-y-4">
      <Card size="sm">
        <CardContent className="flex items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="text-sm font-medium text-foreground">
              {t("app.settings.theme.show")}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {richMessage(t("app.settings.theme.showDesc"), { server: <span className="font-medium text-foreground">{serverName}</span> })}
            </p>
          </div>
          <Switch
            aria-label={t("app.settings.theme.show")}
            checked={!optedOut}
            onCheckedChange={(checked) => setServerThemeOptOut(serverId, !checked)}
            className="mt-0.5"
          />
        </CardContent>
      </Card>

      <Card size="sm" className="bg-muted/35">
        <CardContent className="flex items-start gap-2.5 text-xs leading-relaxed text-muted-foreground">
          <Eye className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {hasCustomServerTheme
              ? optedOut
                ? t("app.settings.theme.hidden", { server: serverName })
                : t("app.settings.theme.uses", { server: serverName, theme: serverPack.label })
              : t("app.settings.theme.usesDefault", { server: serverName })}
          </span>
        </CardContent>
      </Card>
    </div>
  )
}
