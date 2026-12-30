import type { MeetingSummary } from "@alook/shared/community-meeting"
import { NothingShared } from "@/lib/community/meetings/computer"
import { ApiError } from "@/lib/errors"
import { currentDateLocale, type MessageKey, type useT } from "@/lib/i18n"

export function meetingTitle({ title, createdAt }: Pick<MeetingSummary, "title" | "createdAt">, t: ReturnType<typeof useT>): string {
  return title || t("meetings.untitled", { time: new Date(createdAt).toLocaleString(currentDateLocale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) })
}

const shareTexts = { canceled: "meetings.computerCanceled", missing: "meetings.computerMissing", macMissing: "meetings.computerMacMissing", macOld: "meetings.computerMacOld", appOld: "meetings.computerAppOld", noPicture: "meetings.pictureMissing" } as const satisfies Record<NothingShared["reason"], MessageKey>

/** What to tell the owner when something did not work. */
export function problemOf(error: unknown, otherwise: MessageKey): MessageKey {
  if (error instanceof NothingShared) return shareTexts[error.reason]
  return error instanceof ApiError && error.status === 409 ? "meetings.changedMeanwhile" : otherwise
}
