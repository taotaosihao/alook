"use client"

import { Badge } from "@/components/ui/badge"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import type { BotUsageDay } from "@/hooks/community/use-bots"
import { cn } from "@/lib/utils"
import {
  computeCacheSharePct,
  countActiveTimeDataDays,
  formatActiveDuration,
  formatCompactTokens,
  formatEstimatedCostSummary,
  formatEstimatedDayCost,
  formatExactTokens,
  formatMetricValue,
  formatUsageDayLabel,
  type AggregatedUsageDay,
  type EstimatedCostSummary,
  type UsageMetricMode,
} from "./bot-token-usage-model"
import { translate, useT } from "@/lib/i18n"

function formatSummaryTotal(total: number): string {
  const compact = formatCompactTokens(total)
  const exact = formatExactTokens(total)
  return compact === exact ? compact : `${compact} (${exact})`
}

function buildTokenMixSegments(input: number, output: number, cache: number, rawDay?: BotUsageDay) {
  return [
    {
      key: "output",
      label: translate("people.bots.output"),
      value: output,
      display: rawDay ? formatMetricValue(rawDay.metrics.output, "compact") : formatCompactTokens(output),
      isNull: rawDay ? rawDay.metrics.output === null : false,
      barClass: "bg-primary",
    },
    {
      key: "input",
      label: translate("people.bots.newInput"),
      value: input,
      display: rawDay ? formatMetricValue(rawDay.metrics.input, "compact") : formatCompactTokens(input),
      isNull: rawDay ? rawDay.metrics.input === null : false,
      barClass: "bg-primary/55",
    },
    {
      key: "cache",
      label: translate("people.bots.cached"),
      value: cache,
      display: rawDay ? formatMetricValue(rawDay.metrics.cache, "compact") : formatCompactTokens(cache),
      isNull: rawDay ? rawDay.metrics.cache === null : false,
      barClass: "bg-foreground/20",
    },
  ] as const
}

function TooltipMetricItem({ label, value }: { label: string; value: string }) {
  return (
    <span>
      {label}{" "}
      <span className="font-mono tabular-nums">{value}</span>
    </span>
  )
}

export function MetricTooltipPill({
  label,
  value,
  tooltip,
}: {
  label: string
  value: string
  tooltip: string
}) {
  return (
    <TooltipProvider delay={120}>
      <Tooltip>
        <TooltipTrigger
          delay={80}
          render={
            <Badge variant="secondary" className="cursor-help gap-1 font-mono tabular-nums" />
          }
        >
          <span className="font-sans font-normal text-muted-foreground">{label}</span>
          <span>{value}</span>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6} className="max-w-72 text-xs">
          {tooltip}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

export function TokenMixShareBar({
  input,
  output,
  cache,
  rawDay,
  unavailable,
}: {
  input: number
  output: number
  cache: number
  rawDay?: BotUsageDay
  unavailable?: boolean
}) {
  const t = useT()
  if (unavailable && !rawDay) {
    return (
      <div className="flex min-h-8 flex-col justify-center gap-2">
        <div aria-hidden className="h-1.5 w-full rounded-full bg-muted/60" />
        <span className="text-xs text-muted-foreground">{t("people.bots.noUsageRecordedOnThisDay")}</span>
      </div>
    )
  }

  const total = input + output + cache
  if (total <= 0 && !rawDay) return null

  const segments = buildTokenMixSegments(input, output, cache, rawDay)
  const activeSegments = segments.filter((segment) => segment.value > 0)
  const visibleLegend = rawDay ? segments : activeSegments
  const cacheShare = computeCacheSharePct(total, cache)

  return (
    <div className="flex min-h-8 flex-col justify-center gap-2">
      <div aria-hidden className="flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full bg-muted/60">
        {activeSegments.map((segment) => (
          <div
            key={segment.key}
            className={cn(
              "h-full min-w-1 transition-colors duration-200 ease-out motion-reduce:transition-none first:rounded-l-full last:rounded-r-full",
              segment.barClass,
            )}
            style={{ flex: `${segment.value} 1 0` }}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {visibleLegend.map((segment) => (
          <span key={segment.key} className="inline-flex items-center gap-1.5">
            <span aria-hidden className={cn("size-2 shrink-0 rounded-xs", segment.barClass)} />
            <span>{segment.label}</span>
            <span className={cn("font-mono tabular-nums", segment.isNull ? "text-muted-foreground" : "font-medium text-foreground")}>
              {segment.display}
            </span>
            {segment.key === "cache" && cacheShare !== null && (
              <span className="text-muted-foreground">({cacheShare}%)</span>
            )}
          </span>
        ))}
      </div>
    </div>
  )
}

export function EstimatedCostPill({
  cost,
  selectedDay,
}: {
  cost?: EstimatedCostSummary
  selectedDay: AggregatedUsageDay | null
}) {
  const t = useT()
  const label = selectedDay
    ? formatEstimatedDayCost(selectedDay)
    : (cost ? formatEstimatedCostSummary(cost) : null)

  if (!label) return null

  const isPartial = selectedDay
    ? selectedDay.estimatedCostPartial === true
    : cost?.coverage === "partial"
  const hasApproxCache = !selectedDay && cost?.hasApproximateCache === true

  const tooltipNote = [
    t("people.bots.costNote"),
    isPartial ? t("people.bots.costNotePartial") : null,
    hasApproxCache ? t("people.bots.costNoteApprox") : null,
  ].filter(Boolean).join(" ")

  return <MetricTooltipPill label={t("people.bots.estApi")} value={label} tooltip={tooltipNote} />
}

export function DayTooltipBody({
  day,
  rawDay,
  metricMode = "tokens",
  showActiveTime = false,
}: {
  day: AggregatedUsageDay
  rawDay?: BotUsageDay
  metricMode?: UsageMetricMode
  showActiveTime?: boolean
}) {
  const t = useT()
  const dayCachePct = computeCacheSharePct(day.total, day.cache)
  const dayCostLabel = formatEstimatedDayCost(day)
  const hasActive = showActiveTime && !day.activeUnavailable && day.activeMs > 0
  const header = (
    <div className="flex items-baseline justify-between gap-4">
      <span className="font-medium">
        {formatUsageDayLabel(day.day)}
        {day.period === "in_progress" && <span className="ml-1 opacity-75">{t("people.common.today")}</span>}
      </span>
      <span className="font-mono font-medium tabular-nums">
        {metricMode === "active_time"
          ? (day.activeUnavailable ? t("people.bots.noData") : formatActiveDuration(day.activeMs))
          : (day.unavailable ? t("people.bots.noData") : formatSummaryTotal(day.total))}
      </span>
    </div>
  )

  if (metricMode === "active_time") {
    return (
      <div className="flex flex-col gap-1">
        {header}
        {day.activeUnavailable ? (
          <span className="opacity-75">{t("people.bots.noAgentTimeRecorded")}</span>
        ) : !day.unavailable ? (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 opacity-85">
            <TooltipMetricItem label={t("people.bots.tokens")} value={formatCompactTokens(day.total)} />
            {dayCostLabel && <TooltipMetricItem label={t("people.bots.estApi")} value={dayCostLabel} />}
          </div>
        ) : (
          <span className="opacity-75">{t("people.bots.agentTimeOnly")}</span>
        )}
      </div>
    )
  }

  const segments = buildTokenMixSegments(day.input, day.output, day.cache, rawDay)

  return (
    <div className="flex flex-col gap-1">
      {header}
      {day.unavailable && !rawDay && !hasActive ? (
        <span className="opacity-75">{t("people.bots.noUsageRecorded")}</span>
      ) : (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 opacity-85">
          {(!day.unavailable || rawDay) && segments.map((segment) => (
            <span key={segment.key}>
              {segment.label}{" "}
              <span className="font-mono tabular-nums">{segment.display}</span>
              {segment.key === "cache" && dayCachePct !== null && ` (${dayCachePct}%)`}
            </span>
          ))}
          {hasActive && <TooltipMetricItem label={t("people.bots.agentTime")} value={formatActiveDuration(day.activeMs)} />}
          {dayCostLabel && <TooltipMetricItem label={t("people.bots.estApi")} value={dayCostLabel} />}
        </div>
      )}
    </div>
  )
}

export function ActiveTimeFooterBar({
  selected,
  busiestActiveDay,
  hasActiveTimeData,
  days,
}: {
  selected: AggregatedUsageDay | null
  busiestActiveDay?: AggregatedUsageDay | null
  hasActiveTimeData?: boolean
  days: AggregatedUsageDay[]
}) {
  const t = useT()
  const emptyMessage = selected
    ? (selected.activeUnavailable ? t("people.bots.noAgentTimeRecordedOnThis") : null)
    : (!hasActiveTimeData ? t("people.bots.activeTimeStartsCountingAsYour") : null)

  if (emptyMessage) {
    return (
      <div className="flex min-h-8 items-center text-xs text-muted-foreground">
        {emptyMessage}
      </div>
    )
  }

  const primaryLabel = selected ? t("people.bots.agentTime") : t("people.bots.activeDays")
  const primaryValue = selected
    ? formatActiveDuration(selected.activeMs)
    : `${countActiveTimeDataDays(days)} / ${days.length}`
  const secondary = selected
    ? (!selected.unavailable ? { label: t("people.bots.tokens"), value: formatCompactTokens(selected.total) } : null)
    : (busiestActiveDay && busiestActiveDay.activeMs > 0
        ? { label: t("people.bots.peakDay"), value: `${formatUsageDayLabel(busiestActiveDay.day)} (${formatActiveDuration(busiestActiveDay.activeMs)})` }
        : null)

  return (
    <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className="size-2 shrink-0 rounded-xs bg-primary" />
        <span>{primaryLabel}</span>
        <span className="font-mono font-medium tabular-nums text-foreground">
          {primaryValue}
        </span>
      </span>
      {secondary && (
        <span>
          {secondary.label}{" "}
          <span className="font-mono font-medium tabular-nums text-foreground">
            {secondary.value}
          </span>
        </span>
      )}
    </div>
  )
}
