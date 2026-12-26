import { currentDateLocale } from "@/lib/i18n/locale"
import { translatePublic as translate, type TranslatePublic as TranslateFn } from "@/lib/i18n/public"


const TIME_FMT = { hour: "numeric", minute: "2-digit" } as const
const DATE_FMT = { month: "short", day: "numeric", year: "numeric" } as const
const FULL_FMT = { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" } as const

const formatters = new Map<string, Intl.DateTimeFormat>()

function format(d: Date, options: Intl.DateTimeFormatOptions): string {
  const locale = currentDateLocale()
  const key = `${locale ?? ""}:${JSON.stringify(options)}`
  let formatter = formatters.get(key)
  if (!formatter) formatters.set(key, formatter = new Intl.DateTimeFormat(locale, options))
  return formatter.format(d)
}

function isToday(d: Date) {
  const now = new Date()
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
}

function isYesterday(d: Date) {
  const y = new Date()
  y.setDate(y.getDate() - 1)
  return d.getFullYear() === y.getFullYear() && d.getMonth() === y.getMonth() && d.getDate() === y.getDate()
}

export function formatMessageTime(iso: string | undefined): string {
  if (!iso) return ""
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  if (isToday(d)) return format(d, TIME_FMT)
  if (isYesterday(d)) return translate("app.time.yesterdayAt", { time: format(d, TIME_FMT) })
  return format(d, FULL_FMT)
}

export function formatDateLabel(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  if (isToday(d)) return translate("app.time.today")
  if (isYesterday(d)) return translate("app.time.yesterday")
  return format(d, DATE_FMT)
}

export function formatRelativeTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const diffMs = Date.now() - d.getTime()
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 1) return translate("app.time.now")
  if (mins < 60) return translate("app.time.minutesAgo", { count: mins })
  const hours = Math.floor(mins / 60)
  if (hours < 24) return translate("app.time.hoursAgo", { count: hours })
  const days = Math.floor(hours / 24)
  if (days < 7) return translate("app.time.daysAgo", { count: days })
  return format(d, DATE_FMT)
}

/**
 * Format a future expiration timestamp (e.g., server invite expiry) as a
 * human-readable remaining duration ("in 30m", "in 7d", "in 30d") or
 * "expired" once past. Pass `t` for display text; callers that compare the
 * result leave it out.
 */
export function formatExpiryTime(iso: string, nowMs = Date.now(), t?: TranslateFn): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const diffMs = d.getTime() - nowMs
  if (diffMs <= 0) return t ? t("app.time.expired") : "expired"
  const mins = Math.ceil(diffMs / 60_000)
  if (mins < 60) return mins <= 1
    ? (t ? t("app.time.inUnderMinute") : "in <1m")
    : (t ? t("app.time.inMinutes", { count: mins }) : `in ${mins}m`)
  const hours = Math.round(diffMs / 3_600_000)
  if (hours < 24) return t ? t("app.time.inHours", { count: hours }) : `in ${hours}h`
  const days = Math.round(diffMs / 86_400_000)
  if (days <= 30) return t ? t("app.time.inDays", { count: days }) : `in ${days}d`
  return t ? t("app.time.onDate", { date: format(d, DATE_FMT) }) : `on ${format(d, DATE_FMT)}`
}

// How long the agent has been awake since it last refreshed its context (nap /
// session reset), as a magnitude — "Awake 5m" / "Awake 17h" / "Awake 3d" (Gus
// #672/#674: the awake concept reads clearer than "Refreshed X ago"). Unlike
// formatRelativeTime this has no "ago" and no date fallback — it's an elapsed
// duration, so long-awake agents still read as a running count, not a date.
export function formatAwakeDuration(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ""
  const mins = Math.floor((Date.now() - d.getTime()) / 60_000)
  if (mins < 1) return translate("app.time.awakeUnderMinute")
  if (mins < 60) return translate("app.time.awakeMinutes", { count: mins })
  const hours = Math.floor(mins / 60)
  if (hours < 24) return translate("app.time.awakeHours", { count: hours })
  const days = Math.floor(hours / 24)
  return translate("app.time.awakeDays", { count: days })
}

export function dateKey(iso: string | undefined): string {
  if (!iso) return ""
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ""
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}
