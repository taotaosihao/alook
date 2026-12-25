"use client"

import type { BillingOffer } from "@alook/shared"
import { ArrowRight } from "@/components/icons/lucide"
import { PlanBotDots } from "@/components/pricing/plan-bot-dots"
import { Button } from "@/components/ui/button"
import { resolveUpgradeTiers, type PlanCapacityKind, type PlanCapacityRef, type PlanUpgradeTier } from "@/lib/billing/plan-upgrade"
import { useT, translate, type TranslateFn, type MessageKey } from "@/lib/i18n"

export type CapacityLimitDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onViewPlan: () => void
  summary?: PlanCapacityRef | null
  limit?: number
  planId?: string | null
  planName?: string | null
  isFounder?: boolean
  offers?: readonly BillingOffer[]
}

const countKeys = {
  bot: ["app.billing.botOne", "app.billing.botMany"],
  machine: ["app.billing.machineOne", "app.billing.machineMany"],
} as const
const unit = (count: number, kind: PlanCapacityKind, t: TranslateFn) => t(countKeys[kind][count === 1 ? 0 : 1], { count })

const SLOT_KEYS = {
  bot: {
    full: ["app.billing.bot.fullOne", "app.billing.bot.fullMany"],
    using: ["app.billing.bot.usingOne", "app.billing.bot.usingMany"],
    founder: ["app.billing.bot.founderOne", "app.billing.bot.founderMany"],
    top: ["app.billing.bot.topOne", "app.billing.bot.topMany"],
  },
  machine: {
    full: ["app.billing.machine.fullOne", "app.billing.machine.fullMany"],
    using: ["app.billing.machine.usingOne", "app.billing.machine.usingMany"],
    founder: ["app.billing.machine.founderOne", "app.billing.machine.founderMany"],
    top: ["app.billing.machine.topOne", "app.billing.machine.topMany"],
  },
  online: {
    full: ["app.billing.online.fullOne", "app.billing.online.fullMany"],
    using: ["app.billing.online.usingOne", "app.billing.online.usingMany"],
    founder: ["app.billing.online.founderOne", "app.billing.online.founderMany"],
    top: ["app.billing.online.topOne", "app.billing.online.topMany"],
  },
} as const satisfies Record<string, Record<string, readonly [MessageKey, MessageKey]>>

function toCapacityRef({ summary, limit, planId, planName, isFounder }: Pick<CapacityLimitDialogProps, "summary" | "limit" | "planId" | "planName" | "isFounder">): PlanCapacityRef {
  if (summary) return summary
  return {
    limit: limit ?? 0,
    isFounder,
    ...(planId || planName ? { plan: { id: planId ?? "", displayName: planName ?? "" } } : {}),
  }
}

export function buildCapacityLimitCopy(props: Omit<CapacityLimitDialogProps, "open" | "onOpenChange" | "onViewPlan"> & { kind: PlanCapacityKind; reconnect?: boolean }, t: TranslateFn = translate) {
  const { kind, reconnect = false, offers } = props
  const ref = toCapacityRef(props)
  const limit = ref.limit
  const planId = ref.plan?.id || null
  const planName = ref.plan?.displayName || null
  const isFounder = Boolean(ref.isFounder)
  const tiers = resolveUpgradeTiers(kind, ref, offers)
  const upgradeable = tiers.length > 0
  const slot = SLOT_KEYS[kind === "bot" ? "bot" : reconnect ? "online" : "machine"]
  const form = limit === 1 ? 0 : 1
  const currentPlan = isFounder
    ? t("app.billing.planNamed", { plan: "Founder" })
    : planName ? t("app.billing.planNamed", { plan: planName }) : t("app.billing.planCurrent")
  const title = upgradeable
    ? t("app.billing.needMore", { amount: unit(limit, kind, t) })
    : t(slot.full[form], { count: limit })
  const isTopTier = !isFounder && Boolean(planName) && (planId?.toLowerCase() === "house" || (offers !== undefined && offers.length > 0))
  const using = t(slot.using[form], { count: limit, plan: currentPlan })
  const nonUpgradeLead = isFounder
    ? t(slot.founder[form], { count: limit })
    : isTopTier ? t(slot.top[form], { count: limit, plan: planName ?? "" }) : using
  const pair = (first: string, second: string) => t("app.sentencePair", { first, second })
  const description =
    kind === "bot"
      ? upgradeable
        ? pair(using, t("app.billing.botUpgradeHint"))
        : pair(nonUpgradeLead, t("app.billing.botFreeHint"))
      : upgradeable
        ? reconnect
          ? t(limit === 1 ? "app.billing.reconnectUpgradeOne" : "app.billing.reconnectUpgradeMany", { count: limit, plan: currentPlan })
          : t(limit === 1 ? "app.billing.machineUpgradeOne" : "app.billing.machineUpgradeMany", { count: limit, plan: currentPlan })
        : pair(nonUpgradeLead, t(reconnect ? "app.billing.reconnectFreeHint" : "app.billing.machineFreeHint"))
  return { tiers, upgradeable, title, description }
}

export function PlanUpgradeTierList({ kind, tiers }: { kind: PlanCapacityKind; tiers: readonly PlanUpgradeTier[] }) {
  const t = useT()
  if (tiers.length === 0) return null
  return (
    <div data-slot="plan-upgrade-tiers" className="divide-y divide-border rounded-lg border border-border bg-muted/40">
      {tiers.map((tier) => {
        const botText = unit(tier.botLimit, "bot", t)
        const machineText = unit(tier.machineLimit, "machine", t)
        return (
          <div key={tier.id} className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="font-brand text-xl leading-none font-bold text-foreground">{tier.displayName}</span>
                {tier.priceLabel && <span className="text-xs font-medium text-muted-foreground tabular-nums">{tier.priceLabel}</span>}
              </div>
              <p className="text-xs text-muted-foreground tabular-nums">
                {kind === "machine" ? t("app.billing.includes", { amount: botText }) : `${botText} · ${machineText}`}
              </p>
            </div>
            {kind === "bot" ? (
              <PlanBotDots count={tier.botLimit} className="h-7 w-16 shrink-0 text-foreground/45" />
            ) : (
              <span className="shrink-0 font-mono text-xs font-medium text-foreground tabular-nums">{machineText}</span>
            )}
          </div>
        )
      })}
    </div>
  )
}

export function CapacityLimitFooterActions({ upgradeable, onClose, onViewPlan }: { upgradeable: boolean; onClose: () => void; onViewPlan: () => void }) {
  const t = useT()
  const openPlans = () => { onClose(); onViewPlan() }
  return upgradeable ? (
    <>
      <Button variant="outline" onClick={onClose}>{t("app.billing.notNow")}</Button>
      <Button onClick={openPlans}>{t("app.billing.upgrade")}</Button>
    </>
  ) : (
    <>
      <Button variant="outline" onClick={openPlans}>{t("app.billing.viewPlan")}</Button>
      <Button onClick={onClose}>{t("app.billing.gotIt")}</Button>
    </>
  )
}

export function CapacityUpgradeStrip({ kind, summary, offers, onUpgrade, testId }: { kind: PlanCapacityKind; summary: PlanCapacityRef | null; offers?: readonly BillingOffer[]; onUpgrade: () => void; testId?: string }) {
  const t = useT()
  if (!summary || summary.limit <= 0 || (summary.ownedCount ?? 0) < summary.limit) return null
  const tiers = resolveUpgradeTiers(kind, summary, offers)
  if (tiers.length === 0) return null
  const topTier = tiers[tiers.length - 1]!
  const maxLimit = kind === "bot" ? topTier.botLimit : topTier.machineLimit
  const one = summary.limit === 1
  const leadKey = kind === "bot"
    ? one ? "app.billing.botSlotsOne" : "app.billing.botSlotsMany"
    : one ? "app.billing.machineSlotsOne" : "app.billing.machineSlotsMany"
  const lead = t(leadKey, { count: summary.limit })
  const amount = unit(maxLimit, kind, t)
  const detail = tiers.length === 1 ? t("app.billing.upgradeTo", { plan: topTier.displayName, amount }) : t("app.billing.upgradeUpTo", { amount })
  return (
    <div data-slot="capacity-upgrade-banner" data-testid={testId} className="flex flex-col gap-2.5 rounded-xl border border-dashed border-foreground/20 bg-card/80 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <p className="min-w-0 text-sm text-foreground/75">
        <span className="font-medium text-foreground tabular-nums">{lead}</span> {detail}
      </p>
      <div className="flex shrink-0 items-center gap-3">
        {kind === "bot" && <PlanBotDots count={tiers[0]!.botLimit} className="hidden h-6 w-14 shrink-0 text-foreground/45 sm:block" />}
        <Button variant="secondary" size="sm" className="w-fit shrink-0 px-3" onClick={onUpgrade}>
          {t("app.billing.upgrade")}
          <ArrowRight className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
    </div>
  )
}
