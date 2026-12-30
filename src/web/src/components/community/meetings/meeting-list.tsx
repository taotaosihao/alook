"use client"

import { Mic } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useMeetingList } from "@/hooks/community/use-meetings"
import { meetingStore } from "@/lib/community/meetings/meeting-store"
import { currentDateLocale, useT } from "@/lib/i18n"
import { EmptyState } from "../empty-state"
import { meetingTitle } from "./meeting-title"

const control = "h-11 sm:h-9"
const states = { recording: "meetings.stateRecording", paused: "meetings.statePaused", ended: null } as const

export function MeetingList() {
  const t = useT()
  const list = useMeetingList()
  const meetings = list.data?.pages.flatMap((page) => page.meetings) ?? []
  if (list.isError) return <div className="flex items-center gap-2 text-sm text-destructive"><p role="alert">{t("meetings.loadError")}</p><Button className={control} variant="outline" onClick={() => { void list.refetch() }}>{t("todos.retry")}</Button></div>
  if (list.isPending) return <div role="status" aria-label={t("meetings.loading")} className="grid gap-2"><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /></div>
  if (meetings.length === 0) return <div className="flex min-h-42"><EmptyState compact icon={Mic} label={t("meetings.empty")} description={t("meetings.emptyDesc")} /></div>
  return (
    <div className="grid gap-4">
      <ul className="divide-y divide-border rounded-lg border">
        {meetings.map((meeting) => {
          const state = states[meeting.state]
          return (
            <li key={meeting.id}>
              <button type="button" className="flex min-h-14 w-full min-w-0 items-center gap-2 px-4 py-3 text-left transition-colors duration-150 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset" onClick={() => meetingStore.open(meeting.id)}>
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{meetingTitle(meeting, t)}</span>
                {state ? <span className="shrink-0 text-xs text-destructive">{t(state)}</span> : null}
                <time className="shrink-0 text-xs text-muted-foreground" dateTime={meeting.createdAt}>{new Date(meeting.createdAt).toLocaleDateString(currentDateLocale(), { month: "short", day: "numeric" })}</time>
              </button>
            </li>
          )
        })}
      </ul>
      {list.hasNextPage ? <Button className={`${control} justify-self-center`} variant="outline" disabled={list.isFetching} onClick={() => { void list.fetchNextPage() }}>{t("todos.loadMore")}</Button> : null}
    </div>
  )
}
