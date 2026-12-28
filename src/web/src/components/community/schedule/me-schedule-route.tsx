"use client"

import { useCallback, useMemo, useState } from "react"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Skeleton } from "@/components/ui/skeleton"
import { createPreloadableLazy } from "@/lib/preloadable-lazy"
import { NOTES_HREF, TODOS_HREF } from "@/lib/community/navigation/machine-tools"
import { useCommunityModuleLocation } from "@/contexts/community/module-route"
import { useBots } from "@/hooks/community/use-bots"
import { useCommunityViewSource } from "@/hooks/community/use-community-view-source"
import {
  usePrefetchAdjacentScheduleRanges,
  useScheduleBoundMessage,
  useScheduleEvents,
} from "@/hooks/community/use-schedule"
import { useStartBotChat } from "@/hooks/community/use-start-bot-chat"
import { channelHref } from "@/lib/community/navigation/community-route"
import { mapScheduleListResponse } from "@/lib/community/bots/schedule"
import { useUiHandlers } from "@/stores/community"
import {
  addLocalDays,
  getAgendaQueryRange,
  getWeekQueryRange,
  startOfLocalDay,
} from "./schedule-date"
import type {
  ScheduleActor,
  ScheduleSourceMessageView,
  ScheduleViewMode,
} from "./schedule-types"
import { HOME_TAB_COLUMN_CLASS } from "../home-tab-layout"
import { ScheduleSections, type ScheduleSection } from "./schedule-sections"
import { ScheduleWorkspace } from "./schedule-workspace"
import { translate, useT } from "@/lib/i18n"

const Todos = createPreloadableLazy(
  () => import("../machines/workbench-todos").then((module) => module.WorkbenchTodos),
  () => <Skeleton className="h-36 w-full" />,
).Component

const Notes = createPreloadableLazy(
  () => import("../notes/notes-view").then((module) => module.NotesView),
  () => <Skeleton className="h-36 w-full" />,
).Component

const HREFS = { calendar: "/c/me/schedule", todos: TODOS_HREF, notes: NOTES_HREF } as const

const ASK_BOT_SCHEDULE_PROMPT =
  "Help me set up a recurring or one-time schedule for yourself. First ask me what task I want scheduled, when it should run, and which conversation to post in."

export default function MeSchedulePage() {
  const handlers = useUiHandlers()
  const { router, searchParams } = useCommunityModuleLocation()
  const tab = searchParams.get("tab")
  const section: ScheduleSection = tab === "tasks" ? "todos" : tab === "notes" ? "notes" : "calendar"
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ScheduleSections
        section={section}
        onSectionChange={(next) => router.replace(HREFS[next])}
        onBack={() => handlers.goBackMobile?.()}
      />
      {section === "calendar" ? <ScheduleCalendar /> : (
        <ScrollArea className="min-h-0 flex-1" viewportClassName="scroll-fade-y scroll-fade-4" contentClassName="p-4 sm:p-6">
          <div className={HOME_TAB_COLUMN_CLASS}>
            <div className="mx-auto max-w-2xl">{section === "todos" ? <Todos /> : <Notes />}</div>
          </div>
        </ScrollArea>
      )}
    </div>
  )
}

function ScheduleCalendar() {
  const t = useT()
  const handlers = useUiHandlers()
  const { router } = useCommunityModuleLocation()
  const bots = useBots()
  const source = useCommunityViewSource("schedule-ask-bot")
  const { start: startBotChat, pending: askingBot } = useStartBotChat(source)

  const [view, setView] = useState<ScheduleViewMode>("week")
  const [anchorDate, setAnchorDate] = useState<Date>(() => startOfLocalDay(new Date()))
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null)
  const [selectedOccurrenceKey, setSelectedOccurrenceKey] = useState<string | null>(null)

  const stepDays = view === "week" ? 7 : 14
  const queryRange = useMemo(
    () => (view === "week" ? getWeekQueryRange(anchorDate) : getAgendaQueryRange(anchorDate, 30)),
    [anchorDate, view],
  )
  const adjacentRanges = useMemo(() => {
    const prevAnchor = addLocalDays(anchorDate, -stepDays)
    const nextAnchor = addLocalDays(anchorDate, stepDays)
    const prev = view === "week" ? getWeekQueryRange(prevAnchor) : getAgendaQueryRange(prevAnchor, 30)
    const next = view === "week" ? getWeekQueryRange(nextAnchor) : getAgendaQueryRange(nextAnchor, 30)
    return { prevFrom: prev.from, prevTo: prev.to, nextFrom: next.from, nextTo: next.to }
  }, [anchorDate, stepDays, view])

  const scheduleQuery = useScheduleEvents(queryRange)
  usePrefetchAdjacentScheduleRanges({
    ...adjacentRanges,
    enabled: !scheduleQuery.isPending,
  })

  const avatarByUserId = useMemo(() => {
    const map = new Map<string, string | null>()
    for (const bot of bots.bots) {
      map.set(bot.id, bot.image ?? null)
    }
    return map
  }, [bots.bots])

  const mapped = useMemo(
    () =>
      scheduleQuery.data
        ? mapScheduleListResponse(scheduleQuery.data, avatarByUserId, t)
        : null,
    [avatarByUserId, scheduleQuery.data, t],
  )

  const scheduleBots = useMemo<ScheduleActor[]>(() => {
    const byId = new Map<string, ScheduleActor>()
    for (const bot of bots.bots) {
      byId.set(bot.id, {
        id: bot.id,
        name: bot.name,
        kind: "bot",
        avatarUrl: bot.image,
      })
    }
    for (const creator of mapped?.creators ?? []) {
      if (creator.kind !== "bot") continue
      const existing = byId.get(creator.id)
      byId.set(creator.id, {
        id: creator.id,
        name: creator.name,
        handle: creator.handle,
        kind: "bot",
        avatarUrl: existing?.avatarUrl ?? creator.avatarUrl,
      })
    }
    return Array.from(byId.values())
  }, [bots.bots, mapped?.creators])

  const activeSourceMessage = useMemo(() => {
    if (!selectedOccurrenceKey || !mapped) return null
    const found = mapped.occurrences.find(
      (item) =>
        item.occurrenceKey === selectedOccurrenceKey
        && (!selectedBotId || item.event.creator.id === selectedBotId),
    )
    if (!found || !found.event.sourceMessage.accessible) return null
    return found.event.sourceMessage
  }, [mapped, selectedBotId, selectedOccurrenceKey])

  const boundMessage = useScheduleBoundMessage(
    activeSourceMessage,
    Boolean(activeSourceMessage),
  )

  const handleOpenSource = useCallback(
    (sourceMessage: ScheduleSourceMessageView) => {
      if (!sourceMessage.accessible || !sourceMessage.channelId) return
      const seq = sourceMessage.seq ?? undefined
      handlers.cancelPendingNavigation?.()
      setSelectedOccurrenceKey(null)
      if (sourceMessage.serverId) {
        if (handlers.navigate) {
          handlers.navigate(sourceMessage.serverId, sourceMessage.channelId, seq != null ? { seq } : undefined)
        } else {
          router.push(`${channelHref(sourceMessage.serverId, sourceMessage.channelId)}${seq != null ? `?seq=${seq}` : ""}`)
        }
        return
      }
      const href = `/c/me/${encodeURIComponent(sourceMessage.channelId)}${seq != null ? `?seq=${seq}` : ""}`
      if (handlers.navigatePath) handlers.navigatePath(href)
      else router.push(href)
    },
    [handlers, router],
  )

  const handleAskBot = useCallback(
    (botId: string, prompt?: string) => {
      void startBotChat({
        botId,
        content: prompt ?? ASK_BOT_SCHEDULE_PROMPT,
        errorMessage: translate("people.schedule.couldntStartTheScheduleChatTry"),
      })
    },
    [startBotChat],
  )

  const handleOpenBots = useCallback(() => {
    handlers.cancelPendingNavigation?.()
    router.push("/c/me/bots")
  }, [handlers, router])

  const loadError = scheduleQuery.isError && !scheduleQuery.data
    ? t("people.schedule.couldntLoadYourScheduleCheckYour")
    : null

  return (
    <ScheduleWorkspace
      view={view}
      onViewChange={setView}
      anchorDate={anchorDate}
      onAnchorDateChange={setAnchorDate}
      selectedBotId={selectedBotId}
      onSelectedBotIdChange={setSelectedBotId}
      bots={scheduleBots}
      botsLoading={bots.isPending && !bots.data}
      occurrences={mapped?.occurrences ?? []}
      loading={scheduleQuery.isPending && !scheduleQuery.data}
      refreshing={scheduleQuery.isFetching && scheduleQuery.isPlaceholderData}
      error={loadError}
      retrying={scheduleQuery.isFetching}
      onRetry={() => {
        void scheduleQuery.refetch()
      }}
      selectedOccurrenceKey={selectedOccurrenceKey}
      onSelectedOccurrenceKeyChange={setSelectedOccurrenceKey}
      boundMessage={boundMessage}
      onOpenSource={handleOpenSource}
      onAskBot={handleAskBot}
      askingBot={askingBot}
      onOpenBots={handleOpenBots}
    />
  )
}
