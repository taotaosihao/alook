"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from "react"
import {
  applyLocaleToDocument,
  readStoredLocaleMode,
  setLocalePreference,
} from "./locale"
import { createTranslator, type TranslateFn } from "./translate"
import type { Locale, LocaleMode } from "./types"
import { LocaleContext, subscribeLocale, useLocale } from "./locale-context"

interface I18nContextValue {
  mode: LocaleMode
  locale: Locale
  setMode: (next: LocaleMode) => void
  t: TranslateFn
}

function subscribeNothing(): () => void {
  return () => {}
}

function getServerMode(): LocaleMode {
  return "system"
}

const I18nContext = createContext<I18nContextValue | null>(null)

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const mode = useSyncExternalStore(subscribeLocale, readStoredLocaleMode, getServerMode)
  const locale = useLocale()

  useEffect(() => {
    applyLocaleToDocument(locale)
  }, [locale])

  const setMode = useCallback((next: LocaleMode) => {
    setLocalePreference(next)
  }, [])

  const t = useMemo(() => createTranslator(locale), [locale])

  const value = useMemo<I18nContextValue>(
    () => ({ mode, locale, setMode, t }),
    [mode, locale, setMode, t],
  )

  return (
    <LocaleContext.Provider value={locale}>
      <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
    </LocaleContext.Provider>
  )
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext)
  // Inside the provider its value is enough: no listeners or storage reads per component.
  const mode = useSyncExternalStore(ctx ? subscribeNothing : subscribeLocale, ctx ? getServerMode : readStoredLocaleMode, getServerMode)
  const locale = useLocale()
  const setMode = useCallback((next: LocaleMode) => {
    setLocalePreference(next)
  }, [])
  const fallbackT = useMemo(() => createTranslator(locale), [locale])

  return ctx ?? { mode, locale, setMode, t: fallbackT }
}

export function useT(): TranslateFn {
  return useI18n().t
}
