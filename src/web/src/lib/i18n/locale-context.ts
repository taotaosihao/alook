"use client"

import { createContext, useContext, useSyncExternalStore } from "react"
import { readStoredLocaleMode, resolveLocale } from "./locale"
import { LOCALE_CHANGE_EVENT, LOCALE_STORAGE_KEY, type Locale } from "./types"

/** The provider's language. Components inside it need no listeners or storage reads of their own. */
export const LocaleContext = createContext<Locale | null>(null)

export function subscribeLocale(onStoreChange: () => void): () => void {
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

function subscribeNothing(): () => void {
  return () => {}
}

function getClientLocale(): Locale {
  return resolveLocale(readStoredLocaleMode())
}

function getServerLocale(): Locale {
  return "en"
}

export function useLocale(): Locale {
  const provided = useContext(LocaleContext)
  const own = useSyncExternalStore(provided ? subscribeNothing : subscribeLocale, provided ? getServerLocale : getClientLocale, getServerLocale)
  return provided ?? own
}
