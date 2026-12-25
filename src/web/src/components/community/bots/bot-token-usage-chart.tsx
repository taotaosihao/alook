"use client"

import { useAtom, useCreateAtom } from "@tanstack/react-store"
import { useMemo } from "react"
import { isPresenceOnline } from "@alook/shared"
import { Activity, BarChart3, Bot as BotIcon, Brain, ChevronLeft, ChevronRight, Monitor, Terminal } from "@/components/icons/lucide"
import { AgentAvatar } from "@/components/avatar"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { tid } from "@/lib/community/testids"
import { cn } from "@/lib/utils"
import type { BotMachineGroup } from "./bot-list-types"
import { PlanTokenCapacityCard } from "./plan-token-capacity-view"
import {
  formatCompactTokens,
  rollupBreakdownsUsage,
  rollupCollectionUsage,
  rollupMachinesUsage,
  sortBotUsageByActiveTime,
  type UsageMetricMode,
  type UsageWindowDays,
} from "./bot-token-usage-model"
import { InteractiveUsageChart } from "./bot-token-usage-series-chart"
import {
  DetailMetricTabs,
  LeaderboardRowButton,
  ProviderBadgeIcon,
  modelLogoProvider,
  pluralCount,
} from "./bot-token-usage-ui"
import { BotUsageDetailDialogs, type UsageDetailTarget } from "./bot-token-usage-dialogs"
import { useT, type MessageKey } from "@/lib/i18n"

const LEADERBOARD_PAGE_SIZE = 5

type BoardTab = "bot" | "machine" | "agent" | "model"

const BOARD_TABS: ReadonlyArray<{
  value: BoardTab
  labelKey: MessageKey
  columnLabelKey: MessageKey
  countKey: MessageKey
  icon: typeof BotIcon
}> = [
  { value: "bot", labelKey: "people.bots.byBot", columnLabelKey: "people.common.bot", countKey: "people.bots.pageCountBots", icon: BotIcon },
  { value: "machine", labelKey: "people.bots.byMachine", columnLabelKey: "people.common.machine", countKey: "people.bots.pageCountMachines", icon: Monitor },
  { value: "agent", labelKey: "people.bots.byAgent", columnLabelKey: "people.bots.agent", countKey: "people.bots.pageCountAgents", icon: Terminal },
  { value: "model", labelKey: "people.bots.byModel", columnLabelKey: "people.common.model", countKey: "people.bots.pageCountModels", icon: Brain },
]

export { BotTokenUsageSkeleton } from "./bot-token-usage-skeleton"

export function BotTokenUsagePanel({
  groups,
  machineName,
  windowDays,
  onWindowDaysChange,
}: {
  groups: BotMachineGroup[]
  machineName: (machineId: string) => string
  windowDays: UsageWindowDays
  onWindowDaysChange: (days: UsageWindowDays) => void
}) {
  const t = useT()
  const allBots = useMemo(() => groups.flatMap((group) => group.bots), [groups])
  const rollup = useMemo(() => rollupCollectionUsage(allBots, windowDays), [allBots, windowDays])
  const machines = useMemo(
    () => rollupMachinesUsage(groups, machineName, windowDays),
    [groups, machineName, windowDays],
  )
  const breakdowns = useMemo(
    () => rollupBreakdownsUsage(allBots, windowDays),
    [allBots, windowDays],
  )
  const machineLabelByBotId = useMemo(() => {
    const map = new Map<string, string>()
    for (const group of groups) {
      const label = machineName(group.machineId)
      for (const bot of group.bots) map.set(bot.id, label)
    }
    return map
  }, [groups, machineName])
  const groupById = useMemo(
    () => new Map(groups.map((group) => [group.machineId, group])),
    [groups],
  )

  const [selectedDayKey, setSelectedDayKey] = useAtom(useCreateAtom<string | null>(null))
  const [boardTab, setBoardTab] = useAtom(useCreateAtom<BoardTab>("bot"))
  const [botMetricMode, setBotMetricMode] = useAtom(useCreateAtom<UsageMetricMode>("tokens"))
  const [page, setPage] = useAtom(useCreateAtom(1))
  const [detailTarget, setDetailTarget] = useAtom(useCreateAtom<UsageDetailTarget>(null))

  const effectiveSelectedDayKey =
    selectedDayKey && rollup.days.some((day) => day.day === selectedDayKey)
      ? selectedDayKey
      : null

  const isBotActiveTimeBoard = boardTab === "bot" && botMetricMode === "active_time"
  const rankedBots = useMemo(
    () => (isBotActiveTimeBoard ? sortBotUsageByActiveTime(rollup.byBot) : rollup.byBot),
    [isBotActiveTimeBoard, rollup.byBot],
  )

  if (rollup.supportedBotCount === 0) {
    return (
      <Card
        data-shell="cassette"
        data-testid={tid.botUsagePanel}
        className="flex flex-col items-center justify-center gap-2 p-8 text-center"
      >
        <BarChart3 className="size-5 text-muted-foreground" />
        <h2 className="text-balance text-base font-semibold text-foreground">{t("people.bots.noUsageYet")}</h2>
        <p className="max-w-sm text-pretty text-xs text-muted-foreground">
          {t("people.bots.usageShowsUpHereOnceYour")}
        </p>
      </Card>
    )
  }

  const showEmptyBoard = (isBotActiveTimeBoard && rollup.totalActiveMs <= 0)
    || (boardTab === "agent" && breakdowns.byAgent.length === 0)
    || (boardTab === "model" && breakdowns.byModel.length === 0)
  const activeRowsCount = showEmptyBoard
    ? 0
    : {
        bot: rankedBots.length,
        machine: machines.length,
        agent: breakdowns.byAgent.length,
        model: breakdowns.byModel.length,
      }[boardTab]
  const totalPages = Math.max(1, Math.ceil(activeRowsCount / LEADERBOARD_PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const startIndex = (safePage - 1) * LEADERBOARD_PAGE_SIZE
  const pageOf = <T,>(items: readonly T[]) => items.slice(startIndex, startIndex + LEADERBOARD_PAGE_SIZE)
  const peakBotValue = isBotActiveTimeBoard ? (rankedBots[0]?.activeMs ?? 0) : (rankedBots[0]?.total ?? 0)
  const activeBoardMeta = BOARD_TABS.find((tab) => tab.value === boardTab)!

  return (
    <div data-testid={tid.botUsagePanel} className="flex flex-col gap-4">
      <Card data-shell="cassette" data-testid={tid.botUsageOverview} className="flex flex-col gap-3 p-4">
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="text-balance text-base font-semibold leading-snug tracking-tight text-foreground">
              {t("people.bots.totalUsage")}
            </h2>
            <span className="text-xs text-muted-foreground">
              {pluralCount(machines.length, "machine")} · {pluralCount(rollup.supportedBotCount, "bot")}
            </span>
          </div>
          <Tabs
            value={String(windowDays)}
            onValueChange={(value) => {
              if (value === "7" || value === "30") onWindowDaysChange(Number(value) as UsageWindowDays)
            }}
          >
            <TabsList className="h-auto shrink-0 p-0.5">
              {([7, 30] as const).map((days) => (
                <TabsTrigger
                  key={days}
                  value={String(days)}
                  data-testid={tid.botUsageOverviewPeriod(days)}
                  className="min-h-11 px-3 text-xs sm:min-h-7 sm:px-2.5"
                >
                  {t("people.bots.daysd", { days })}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>

        <InteractiveUsageChart
          series={rollup}
          windowDays={windowDays}
          selectedDayKey={effectiveSelectedDayKey}
          onSelectDay={setSelectedDayKey}
          heightClass="h-24"
          barTestId={tid.botUsageOverviewDay}
          summaryTestId={tid.botUsageOverviewSummary}
          ariaLabel={t("people.bots.totalTokenUsageOverTheLast", { days: windowDays })}
        />
      </Card>

      <Card data-shell="cassette" className="flex flex-col gap-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="text-balance text-base font-semibold leading-snug tracking-tight text-foreground">
              {t("people.bots.topUsage")}
            </h2>
            <span className="text-xs text-muted-foreground">
              {t("people.bots.lastDaysDaysSelectARow", { days: windowDays })}
            </span>
          </div>

          <Tabs
            value={boardTab}
            onValueChange={(value) => {
              if (value === "bot" || value === "machine" || value === "agent" || value === "model") {
                setBoardTab(value)
                setPage(1)
              }
            }}
            className="w-full sm:w-auto"
          >
            <TabsList className="grid h-auto w-full shrink-0 grid-cols-4 p-0.5 sm:inline-flex sm:w-auto">
              {BOARD_TABS.map(({ value, labelKey, icon: Icon }) => (
                <TabsTrigger key={value} value={value} className="min-h-10 gap-1.5 px-1.5 text-xs sm:min-h-8 sm:px-2.5">
                  <Icon aria-hidden="true" className="hidden size-3.5 sm:inline-block" />
                  {t(labelKey)}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>

        {boardTab === "bot" && (
          <DetailMetricTabs
            value={botMetricMode}
            onChange={(next) => {
              setBotMetricMode(next)
              setPage(1)
            }}
            metricTestId={tid.botUsageLeaderboardMetric}
          />
        )}

        {showEmptyBoard ? (
          <div className="flex flex-col items-center justify-center gap-1.5 py-6 text-center">
            <span className="grid size-8 place-items-center rounded-md bg-secondary text-muted-foreground">
              {boardTab === "bot" ? <Activity className="size-4" /> : boardTab === "agent" ? <Terminal className="size-4" /> : <Brain className="size-4" />}
            </span>
            <p className="text-sm font-medium text-foreground">
              {boardTab === "bot"
                ? t("people.bots.noAgentTimeRecordedYet")
                : boardTab === "agent"
                  ? t("people.bots.noAgentBreakdownRecordedYet")
                  : t("people.bots.noModelBreakdownRecordedYet")}
            </p>
            <p className="max-w-sm text-pretty text-xs text-muted-foreground">
              {boardTab === "bot"
                ? t("people.bots.agentTimeCountsActiveWorkAcross")
                : t("people.bots.newUsageWillBeGroupedBy")}
            </p>
          </div>
        ) : (
        <div className="flex flex-col">
          <div className="grid grid-cols-[2.5rem_minmax(0,1fr)_auto] items-center gap-4 border-b border-dashed border-border pb-2 text-xs font-medium text-muted-foreground sm:grid-cols-[2.5rem_minmax(0,1fr)_auto_6.5rem]">
            <span>{t("people.bots.rank")}</span>
            <span>{t(activeBoardMeta.columnLabelKey)}</span>
            <span className="hidden text-right sm:block">{t("people.bots.share")}</span>
            <span className="text-right">{isBotActiveTimeBoard ? t("people.bots.agentTime") : t("people.bots.tokens")}</span>
          </div>

          <div className="-mx-2 flex flex-col divide-y divide-dashed divide-border/70">
            {boardTab === "bot" ? (
              pageOf(rankedBots).map((item, idx) => (
                <LeaderboardRowButton
                  key={item.id}
                  testId={tid.botUsageTrigger(item.id)}
                  rank={startIndex + idx + 1}
                  icon={<AgentAvatar name={item.name} avatarUrl={item.image} seed={item.id} size={28} />}
                  title={item.name}
                  subtitle={machineLabelByBotId.get(item.id)}
                  metricMode={isBotActiveTimeBoard ? "active_time" : "tokens"}
                  total={item.total}
                  peak={peakBotValue}
                  activeMs={item.activeMs}
                  activeSharePct={item.activeSharePct}
                  cost={item.estimatedCost}
                  onClick={() => setDetailTarget({ kind: "bot", id: item.id, metric: isBotActiveTimeBoard ? "active_time" : undefined })}
                />
              ))
            ) : boardTab === "machine" ? (
              pageOf(machines).map((item, idx) => {
                const group = groupById.get(item.machineId)
                const hasStatus = group?.machine?.status !== undefined
                const online = isPresenceOnline(group?.machine?.status)
                const statusLabel = hasStatus ? (online ? t("machines.online") : t("machines.offline")) : null
                return (
                  <LeaderboardRowButton
                    key={item.machineId}
                    testId={tid.machineTokenUsage(item.machineId)}
                    rank={startIndex + idx + 1}
                    icon={(
                      <span className="grid size-7 shrink-0 place-items-center rounded-md bg-secondary text-muted-foreground">
                        <Monitor className="size-3.5" />
                      </span>
                    )}
                    title={(
                      <span className="flex min-w-0 items-center gap-2">
                        <span title={item.name} className="truncate text-sm font-medium leading-tight text-foreground">
                          {item.name}
                        </span>
                        <span
                          aria-hidden
                          className={cn(
                            "inline-block size-1.5 shrink-0 rounded-full",
                            !hasStatus ? "bg-muted-foreground" : online ? "bg-status-online" : "bg-status-offline",
                          )}
                        />
                      </span>
                    )}
                    subtitle={[statusLabel, pluralCount(item.botCount, "bot")].filter(Boolean).join(" · ")}
                    total={item.total}
                    peak={machines[0]?.total ?? 0}
                    cost={item.estimatedCost}
                    onClick={() => setDetailTarget({ kind: "machine", machineId: item.machineId })}
                  />
                )
              })
            ) : boardTab === "agent" ? (
              pageOf(breakdowns.byAgent).map((item, idx) => (
                <LeaderboardRowButton
                  key={item.backendId}
                  testId={tid.botUsageAgent(item.backendId)}
                  rank={startIndex + idx + 1}
                  icon={<ProviderBadgeIcon provider={item.backendId} size="md" />}
                  title={item.label}
                  subtitle={`${pluralCount(item.modelCount, "model")} · ${pluralCount(item.botCount, "bot")}`}
                  total={item.total}
                  peak={breakdowns.byAgent[0]?.total ?? 0}
                  cost={item.estimatedCost}
                  onClick={() => setDetailTarget({ kind: "agent", backendId: item.backendId })}
                />
              ))
            ) : (
              pageOf(breakdowns.byModel).map((item, idx) => (
                <LeaderboardRowButton
                  key={item.key}
                  testId={tid.botUsageModel(item.key)}
                  rank={startIndex + idx + 1}
                  icon={<ProviderBadgeIcon provider={modelLogoProvider(item.model, item.backendId)} size="md" />}
                  title={item.label}
                  subtitle={`${item.backendLabel} · ${pluralCount(item.botCount, "bot")}`}
                  total={item.total}
                  peak={breakdowns.byModel[0]?.total ?? 0}
                  cost={item.estimatedCost}
                  unpricedLabel={item.pricing ? undefined : t("people.bots.unpriced")}
                  onClick={() => setDetailTarget({ kind: "model", modelKey: item.key })}
                />
              ))
            )}
          </div>
          {(boardTab === "agent" || boardTab === "model") && breakdowns.unattributedTotal > 0 && (
            <p className="mt-2 border-t border-dashed border-border/70 pt-2 text-xs text-muted-foreground">
              {t("people.bots.countTokensFromEarlierDaysHave", { count: formatCompactTokens(breakdowns.unattributedTotal) })}
            </p>
          )}
        </div>
        )}

        {totalPages > 1 && (
          <div className="flex items-center justify-between gap-2 border-t border-dashed border-border pt-4">
            <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
              {t("people.bots.pagePageTotal", { page: safePage, total: totalPages })}
              <span className="hidden sm:inline">
                {" "}{t(activeBoardMeta.countKey, { count: activeRowsCount })}
              </span>
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={safePage <= 1}
                onClick={() => setPage((current) => Math.max(1, current - 1))}
                className="min-h-11 gap-1 px-3 text-xs sm:min-h-8 sm:px-2.5"
              >
                <ChevronLeft className="size-3.5" />
                {t("people.bots.prev")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={safePage >= totalPages}
                onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
                className="min-h-11 gap-1 px-3 text-xs sm:min-h-8 sm:px-2.5"
              >
                {t("people.bots.next")}
                <ChevronRight className="size-3.5" />
              </Button>
            </div>
          </div>
        )}
      </Card>

      <PlanTokenCapacityCard groups={groups} machineName={machineName} />

      <BotUsageDetailDialogs
        target={detailTarget}
        onTargetChange={setDetailTarget}
        allBots={allBots}
        machineLabelByBotId={machineLabelByBotId}
        groupById={groupById}
        machineName={machineName}
        breakdowns={breakdowns}
        windowDays={windowDays}
      />
    </div>
  )
}
