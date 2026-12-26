import { currentDateLocale, formatMessage, readStoredLocaleMode, resolveLocale } from "./locale"
import { enMessages, type MessageKey } from "./messages/en"
import { zhMessages } from "./messages/zh"
import type { Locale } from "./types"

export { currentDateLocale }

export type TranslateFn = (key: MessageKey, params?: Record<string, string | number>) => string

const MESSAGES: Record<Locale, Record<MessageKey, string>> = {
  en: enMessages,
  zh: zhMessages,
}

export function createTranslator(locale: Locale): TranslateFn {
  const dict = MESSAGES[locale]
  return (key, params) => formatMessage(dict[key] ?? enMessages[key], params)
}

/** For helpers outside React. Components use `useT`, which re-renders on a language change. */
export const translate: TranslateFn = (key, params) =>
  createTranslator(resolveLocale(readStoredLocaleMode()))(key, params)
