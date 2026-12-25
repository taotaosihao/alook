import { currentDateLocale } from "./translate"

const dateFormatters = new Map<string, Intl.DateTimeFormat>()

/** Date formatter for the current language. Call it at render time, not at module level. */
export function dateFormatter(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const locale = currentDateLocale()
  const key = `${locale ?? ""}:${JSON.stringify(options)}`
  let formatter = dateFormatters.get(key)
  if (!formatter) dateFormatters.set(key, formatter = new Intl.DateTimeFormat(locale, options))
  return formatter
}
