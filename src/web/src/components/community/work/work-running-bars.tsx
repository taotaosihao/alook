"use client"

import type { WorkSessionUsage, WorkThreadStatus } from "@alook/shared"
import type { WorkLiveTurnPhase } from "@/stores/community/work-stream"
import { cn } from "@/lib/utils"
import { translate } from "@/lib/i18n"

export function WorkRunningBars({
  className,
  size = "sm",
  tone = "status",
  align = "end",
}: {
  className?: string
  size?: "sm" | "md"
  tone?: "status" | "muted"
  align?: "end" | "center"
}) {
  return (
    <span
      data-slot="work-running-bars"
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 gap-0.5",
        align === "center" ? "items-center" : "items-end",
        tone === "muted" ? "text-muted-foreground" : "text-(--status-online)",
        size === "sm" ? "h-3" : "h-3.5",
        className,
      )}
    >
      <span className={cn("w-0.5 animate-pulse rounded-full bg-current", align === "center" ? "h-[50%]" : "h-[45%]")} />
      <span className={cn("w-0.5 animate-pulse rounded-full bg-current delay-150", align === "center" ? "h-[90%]" : "h-[85%]")} />
      <span className={cn("w-0.5 animate-pulse rounded-full bg-current delay-300", align === "center" ? "h-[65%]" : "h-[60%]")} />
    </span>
  )
}

export function formatRelativeWorkTime(iso: string | null | undefined): string {
  if (!iso) return ""
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return ""
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000))
  if (s < 60) return translate("chat.tour.now")
  if (s < 3600) return translate("chat.work.minutes", { m: Math.floor(s / 60) })
  if (s < 86_400) return translate("chat.work.hours", { h: Math.floor(s / 3600) })
  return translate("chat.work.days", { d: Math.floor(s / 86_400) })
}

export function formatElapsedWorkDuration(startedAtMs: number, nowMs: number): string {
  const s = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000))
  return s < 60 ? translate("chat.work.seconds", { s }) : translate("chat.work.minutesSeconds", { m: Math.floor(s / 60), s: s % 60 })
}

export function formatWorkSessionPhase(
  phase?: WorkLiveTurnPhase,
  status?: WorkThreadStatus,
): string {
  if (status === "waiting_input" || phase === "waiting_input") return translate("chat.work.waitingInput")
  if (phase === "reading") return translate("chat.work.reading")
  if (phase === "starting") return translate("chat.work.starting")
  if (phase === "compacting") return translate("chat.work.summarizing")
  return translate("chat.work.working")
}

function clampContextPercent(value: number): number {
  return Math.min(100, Math.max(0, value))
}

function sanitizeTokenCount(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0
  return value
}

function formatWorkTokenCount(count: number): string {
  const safe = sanitizeTokenCount(count)
  if (safe >= 1_000_000) return `${(safe / 1_000_000).toFixed(1)}M`
  if (safe >= 100_000) return `${Math.round(safe / 1_000)}k`
  if (safe >= 1_000) return `${(safe / 1_000).toFixed(1)}k`
  return String(Math.round(safe))
}

export function formatWorkUsageSummary(usage: WorkSessionUsage): {
  compact: string
  contextPercent: number | null
  highContext: boolean
  detailLines: string[]
} {
  const validContextWindow =
    typeof usage.contextWindow === "number"
    && Number.isFinite(usage.contextWindow)
    && usage.contextWindow > 0
  const validContextTokens =
    typeof usage.contextTokens === "number"
    && Number.isFinite(usage.contextTokens)
    && usage.contextTokens >= 0
  const rawPercent =
    typeof usage.contextPercent === "number" && Number.isFinite(usage.contextPercent)
      ? usage.contextPercent
      : validContextTokens && validContextWindow
        ? (usage.contextTokens! / usage.contextWindow!) * 100
        : null
  const derivedPercent = rawPercent !== null && Number.isFinite(rawPercent)
    ? clampContextPercent(rawPercent)
    : null
  const inputTokens = sanitizeTokenCount(usage.inputTokens)
  const outputTokens = sanitizeTokenCount(usage.outputTokens)
  const totalTokens = inputTokens + outputTokens
  const compact = derivedPercent !== null
    ? translate("chat.work.contextPercent", { percent: Math.round(derivedPercent) })
    : translate("chat.work.tokens", { count: formatWorkTokenCount(totalTokens) })
  const detailLines = [
    translate("chat.work.inOut", { input: formatWorkTokenCount(inputTokens), output: formatWorkTokenCount(outputTokens) }),
  ]
  if (typeof usage.cacheReadTokens === "number" && Number.isFinite(usage.cacheReadTokens) && usage.cacheReadTokens > 0) {
    detailLines.push(translate("chat.work.cacheRead", { count: formatWorkTokenCount(usage.cacheReadTokens) }))
  }
  if (typeof usage.cacheWriteTokens === "number" && Number.isFinite(usage.cacheWriteTokens) && usage.cacheWriteTokens > 0) {
    detailLines.push(translate("chat.work.cacheWrite", { count: formatWorkTokenCount(usage.cacheWriteTokens) }))
  }
  if (validContextTokens && validContextWindow) {
    detailLines.push(
      translate("chat.work.contextOf", { used: formatWorkTokenCount(usage.contextTokens!), total: formatWorkTokenCount(usage.contextWindow!), percent: Math.round(derivedPercent ?? 0) }),
    )
  }
  return {
    compact,
    contextPercent: derivedPercent,
    highContext: derivedPercent !== null && derivedPercent >= 80,
    detailLines,
  }
}

export function WorkMachineLabel({
  online,
  label,
  dotOnly = false,
  className,
}: {
  online: boolean
  label: string
  dotOnly?: boolean
  className?: string
}) {
  return (
    <span
      data-slot="work-machine-label"
      data-online={online || undefined}
      title={dotOnly ? translate(online ? "chat.work.machineOnline" : "chat.work.machineOffline", { name: label }) : label}
      className={cn("inline-flex min-w-0 items-center gap-1.5 font-mono text-xs text-muted-foreground", className)}
    >
      <span
        aria-hidden="true"
        className={cn("inline-block size-1.5 shrink-0 rounded-full", online ? "bg-status-online" : "bg-status-offline")}
      />
      {dotOnly ? <span className="sr-only">{label}</span> : <span className="min-w-0 truncate">{label}</span>}
    </span>
  )
}
