"use client"

import { useMemo } from "react"
import { formatMessage, readStoredLocaleMode, resolveLocale } from "./locale"
import { baseEn } from "./messages/areas/base.en"
import { baseZh } from "./messages/areas/base.zh"
import type { Locale } from "./types"
import { useLocale } from "./locale-context"

/**
 * Translations for modules that the root layout loads on every page, public ones included.
 * They must not import `@/lib/i18n`, which carries the full dictionaries.
 */
export type BaseMessageKey = keyof typeof baseEn
type TranslateBase = (key: BaseMessageKey, params?: Record<string, string | number>) => string

function createBaseTranslator(locale: Locale): TranslateBase {
  const messages = locale === "zh" ? baseZh : baseEn
  return (key, params) => formatMessage(messages[key], params)
}

export function useBaseT(): TranslateBase {
  const locale = useLocale()
  return useMemo(() => createBaseTranslator(locale), [locale])
}

export const translateBase: TranslateBase = (key, params) =>
  createBaseTranslator(resolveLocale(readStoredLocaleMode()))(key, params)
