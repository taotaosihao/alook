"use client"

import { useAtom, useCreateAtom } from "@tanstack/react-store"
import { isTauri } from "@alook/shared/mode"
import { useCallback, useEffect } from "react"
import { GeneratedAvatar } from "@/components/avatar/generated-avatar"
import technostalgia from "@/components/brand/technostalgia"
import { Button } from "@/components/ui/button"
import { announceAnalyticsConsent, persistAnalyticsConsent, type AnalyticsConsentDecision } from "@/lib/analytics-consent"
import { tid } from "@/lib/community/testids"
import { useT } from "@/lib/i18n"
import { reloadAnalyticsDocument, useStoredAnalyticsConsent } from "./analytics-consent"

function useAnalyticsConsentChoice() {
  const [saving, setSaving] = useAtom(useCreateAtom<AnalyticsConsentDecision | null>(null))
  const [error, setError] = useAtom(useCreateAtom(false))

  const choose = useCallback(async (decision: AnalyticsConsentDecision) => {
    setSaving(decision)
    setError(false)
    try {
      await persistAnalyticsConsent(decision)
      announceAnalyticsConsent(decision)
      if (!isTauri()) reloadAnalyticsDocument()
    } catch {
      setError(true)
    } finally {
      setSaving(null)
    }
  }, [setError, setSaving])

  return { choose, saving, error }
}

const CONSENT_AVATAR_SLOTS = [
  "left-0 -rotate-7 delay-50",
  "left-7.25 rotate-3 delay-110",
  "left-14.5 rotate-8 delay-170",
] as const

function ConsentButtons({
  saving,
  onChoose,
}: {
  saving: AnalyticsConsentDecision | null
  onChoose: (decision: AnalyticsConsentDecision) => void
}) {
  const t = useT()
  const [avatarSeeds, setAvatarSeeds] = useAtom(useCreateAtom([
    "analytics-consent-lantern",
    "analytics-consent-pocket",
    "analytics-consent-orbit",
  ]))

  useEffect(() => {
    setAvatarSeeds(Array.from({ length: 3 }, (_, index) => (
      globalThis.crypto?.randomUUID?.() ?? `analytics-consent-${Date.now()}-${index}`
    )))
  }, [setAvatarSeeds])

  return (
    <div className="grid w-full shrink-0 grid-cols-2 items-end gap-2.25 sm:w-auto">
      <Button
        variant="outline"
        type="button"
        className="relative z-1 min-h-11 px-4"
        disabled={saving !== null}
        data-testid={tid.analyticsConsentNecessary}
        onClick={() => onChoose("denied")}
      >
        {saving === "denied" ? t("app.saving") : t("app.consent.necessary")}
      </Button>
      <span className="group relative block pt-7.5">
        <span
          className="pointer-events-none absolute top-0 right-2 z-0 block h-8 w-22.5"
          aria-hidden="true"
          data-testid={tid.analyticsConsentAvatarCluster}
        >
          {avatarSeeds.map((seed, index) => (
            <span
              className={`absolute bottom-0 block size-7.5 origin-bottom translate-y-px drop-shadow-sm transition-transform duration-300 ease-out group-focus-within:-translate-y-2 group-focus-within:-rotate-6 group-hover:-translate-y-2 group-hover:-rotate-6 motion-reduce:transition-none ${CONSENT_AVATAR_SLOTS[index] ?? ""}`}
              key={seed}
            >
              <GeneratedAvatar seed={seed} size="100%" className="size-full rounded-lg" />
            </span>
          ))}
        </span>
        <Button
          type="button"
          variant="default"
          className="relative z-1 min-h-11 w-full px-4"
          disabled={saving !== null}
          data-testid={tid.analyticsConsentAllow}
          onClick={() => onChoose("granted")}
        >
          {saving === "granted" ? t("app.saving") : t("app.consent.allow")}
        </Button>
      </span>
    </div>
  )
}

export function AnalyticsPreferenceControl() {
  const t = useT()
  const { ready, decision } = useStoredAnalyticsConsent()
  const { choose, saving, error } = useAnalyticsConsentChoice()
  const status = decision === "granted"
    ? t("app.consent.granted")
    : decision === "denied"
      ? t("app.consent.denied")
      : t("app.consent.default")

  return (
    <section
      id="analytics-choices"
      className={`${technostalgia.theme} relative isolate mb-12 grid grid-cols-1 items-stretch gap-3.5 rounded-(--radius) border border-border bg-card p-5.5 text-foreground shadow-(--e1) sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-6`}
      data-testid={tid.analyticsPreferenceControl}
    >
      <div className="min-w-0 flex-1">
        <p className="m-0 mb-1 font-sans text-xs leading-snug font-semibold tracking-widest text-muted-foreground">
          {t("app.consent.eyebrow")}
        </p>
        <h2 className="m-0 font-sans text-3xl leading-tight font-semibold tracking-normal text-foreground">
          {t("app.consent.title")}
        </h2>
        <p className="m-0 mt-1.5 font-sans text-sm leading-relaxed text-muted-foreground">
          {t("app.consent.desc", { status: ready ? status : t("app.consent.reading") })}
        </p>
        {error ? (
          <p className="m-0 mt-1.5 font-sans text-sm leading-relaxed text-destructive" role="alert">
            {t("app.consent.saveError")}
          </p>
        ) : null}
      </div>
      <ConsentButtons saving={saving} onChoose={choose} />
    </section>
  )
}
