"use client"

import { useMemo } from "react"
import { formatMessage, readStoredLocaleMode, resolveLocale } from "./locale"
import { baseEn } from "./messages/areas/base.en"
import { baseZh } from "./messages/areas/base.zh"
import { publicEn } from "./messages/areas/public.en"
import { publicZh } from "./messages/areas/public.zh"
import type { Locale } from "./types"
import { useLocale } from "./locale-context"

export const publicMessagesEn = {
  ...baseEn,
  ...publicEn,
} as const

const publicMessagesZh: Record<PublicMessageKey, string> = {
  ...baseZh,
  ...publicZh,
}

export type PublicMessageKey = keyof typeof publicMessagesEn
export type TranslatePublic = (key: PublicMessageKey, params?: Record<string, string | number>) => string

function createPublicTranslator(locale: Locale): TranslatePublic {
  const messages = locale === "zh" ? publicMessagesZh : publicMessagesEn
  return (key, params) => formatMessage(messages[key], params)
}

export function usePublicT(): TranslatePublic {
  const locale = useLocale()
  return useMemo(() => createPublicTranslator(locale), [locale])
}

export const translatePublic: TranslatePublic = (key, params) =>
  createPublicTranslator(resolveLocale(readStoredLocaleMode()))(key, params)
