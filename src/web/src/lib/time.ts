import { currentDateLocale, translate } from "@/lib/i18n/translate";

export function relativeTime(dateStr: string): string {
  const date = new Date(dateStr);
  if (isNaN(date.getTime())) return "";
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return translate("app.time.justNow");
  if (diffMin < 60) return translate("app.time.minutesAgo", { count: diffMin });
  const diffHrs = Math.floor(diffMin / 60);
  if (diffHrs < 24) return translate("app.time.hoursAgo", { count: diffHrs });
  const diffDays = Math.floor(diffHrs / 24);
  if (diffDays < 7) return translate("app.time.daysAgo", { count: diffDays });
  return date.toLocaleDateString(currentDateLocale() ?? "en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function timeAgo(dateStr: string | null): string {
  if (!dateStr) return translate("app.time.never");
  return relativeTime(dateStr);
}
