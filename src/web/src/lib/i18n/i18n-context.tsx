"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from "react"
import {
  applyLocaleToDocument,
  formatMessage,
  readStoredLocaleMode,
  resolveLocale,
  setLocalePreference,
} from "./locale"
import { enMessages, type MessageKey } from "./messages/en"
import { zhMessages } from "./messages/zh"
import { LOCALE_CHANGE_EVENT, LOCALE_STORAGE_KEY, type Locale, type LocaleMode } from "./types"

type TranslateFn = (key: MessageKey, params?: Record<string, string | number>) => string

interface I18nContextValue {
  mode: LocaleMode
  locale: Locale
  setMode: (next: LocaleMode) => void
  t: TranslateFn
}

const MESSAGES: Record<Locale, Record<MessageKey, string>> = {
  en: enMessages,
  zh: zhMessages,
}

function subscribeLocale(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {}
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === LOCALE_STORAGE_KEY) onStoreChange()
  }
  const onLanguageChange = () => onStoreChange()
  window.addEventListener(LOCALE_CHANGE_EVENT, onStoreChange)
  window.addEventListener("storage", onStorage)
  window.addEventListener("languagechange", onLanguageChange)
  return () => {
    window.removeEventListener(LOCALE_CHANGE_EVENT, onStoreChange)
    window.removeEventListener("storage", onStorage)
    window.removeEventListener("languagechange", onLanguageChange)
  }
}

function getServerMode(): LocaleMode {
  return "system"
}

function getClientLocale(): Locale {
  return resolveLocale(readStoredLocaleMode())
}

function getServerLocale(): Locale {
  return "en"
}

function createTranslator(locale: Locale): TranslateFn {
  const dict = MESSAGES[locale]
  return (key, params) => formatMessage(dict[key] ?? enMessages[key], params)
}

const I18nContext = createContext<I18nContextValue | null>(null)

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const mode = useSyncExternalStore(subscribeLocale, readStoredLocaleMode, getServerMode)
  const locale = useSyncExternalStore(subscribeLocale, getClientLocale, getServerLocale)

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

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext)
  const mode = useSyncExternalStore(subscribeLocale, readStoredLocaleMode, getServerMode)
  const locale = useSyncExternalStore(subscribeLocale, getClientLocale, getServerLocale)
  const setMode = useCallback((next: LocaleMode) => {
    setLocalePreference(next)
  }, [])
  const fallbackT = useMemo(() => createTranslator(locale), [locale])

  return ctx ?? { mode, locale, setMode, t: fallbackT }
}

export function useT(): TranslateFn {
  return useI18n().t
}
