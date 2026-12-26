import {
  LOCALE_ATTR,
  LOCALE_CHANGE_EVENT,
  LOCALE_STORAGE_KEY,
  type Locale,
  type LocaleMode,
} from "./types"

export function isLocaleMode(value: string | null | undefined): value is LocaleMode {
  return value === "system" || value === "en" || value === "zh"
}

export function resolveSystemLocale(language?: string | null): Locale {
  const raw = (language ?? "").trim().toLowerCase()
  return raw.startsWith("zh") ? "zh" : "en"
}

export function resolveLocale(mode: LocaleMode, systemLanguage?: string | null): Locale {
  if (mode === "en" || mode === "zh") return mode
  const navLang = systemLanguage ?? (typeof navigator !== "undefined" ? navigator.language : "en")
  return resolveSystemLocale(navLang)
}

export function readStoredLocaleMode(): LocaleMode {
  if (typeof window === "undefined") return "system"
  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY)
    return isLocaleMode(raw) ? raw : "system"
  } catch {
    return "system"
  }
}

export function applyLocaleToDocument(locale: Locale): void {
  if (typeof document === "undefined") return
  document.documentElement.setAttribute(LOCALE_ATTR, locale)
  document.documentElement.lang = locale === "zh" ? "zh-CN" : "en"
}

export function setLocalePreference(next: LocaleMode): void {
  const mode: LocaleMode = isLocaleMode(next) ? next : "system"
  const resolved = resolveLocale(mode)
  applyLocaleToDocument(resolved)
  if (typeof window !== "undefined") {
    try {
      if (mode === "system") {
        window.localStorage.removeItem(LOCALE_STORAGE_KEY)
      } else {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, mode)
      }
    } catch {}
    window.dispatchEvent(new Event(LOCALE_CHANGE_EVENT))
  }
}

export function formatMessage(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : match,
  )
}

export function currentDateLocale(): string | undefined {
  return resolveLocale(readStoredLocaleMode()) === "zh" ? "zh-CN" : undefined
}
