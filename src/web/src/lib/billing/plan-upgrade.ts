import { isSelfHostedPlan, type BillingOffer } from "@alook/shared"
import { translate, type TranslateFn, type MessageKey } from "@/lib/i18n"

export type PlanCapacityKind = "bot" | "machine"

export type PlanCapacityRef = {
  limit: number
  ownedCount?: number
  plan?: { id: string; displayName: string }
  isFounder?: boolean
}

export type PlanUpgradeTier = {
  id: string
  displayName: string
  botLimit: number
  machineLimit: number
  priceLabel: string | null
}

const FALLBACK_TIERS: readonly PlanUpgradeTier[] = [
  { id: "studio", displayName: "Studio", botLimit: 10, machineLimit: 5, priceLabel: null },
  { id: "house", displayName: "House", botLimit: 40, machineLimit: 10, priceLabel: null },
]

const tierLimit = (tier: Pick<PlanUpgradeTier, "botLimit" | "machineLimit">, kind: PlanCapacityKind) =>
  kind === "bot" ? tier.botLimit : tier.machineLimit

const isMonthly = (offer: BillingOffer) => offer.interval === "month" && offer.intervalCount === 1

const PERIOD_KEYS = {
  day: ["app.period.day", "app.period.days"],
  week: ["app.period.week", "app.period.weeks"],
  month: ["app.period.month", "app.period.months"],
  year: ["app.period.year", "app.period.years"],
} as const satisfies Record<BillingOffer["interval"], readonly [MessageKey, MessageKey]>

export function formatBillingPeriod(offer: Pick<BillingOffer, "interval" | "intervalCount">, t: TranslateFn): string {
  const [one, many] = PERIOD_KEYS[offer.interval]
  return offer.intervalCount === 1 ? t(one) : t(many, { count: offer.intervalCount })
}

export function formatOfferCompactPrice(offer: BillingOffer): string {
  const currency = offer.currency.toUpperCase()
  const digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2
  const value = offer.unitAmount / 10 ** digits
  const amount = new Intl.NumberFormat("en", { style: "currency", currency, maximumFractionDigits: Number.isInteger(value) ? 0 : digits }).format(value)
  const period = offer.intervalCount !== 1
    ? formatBillingPeriod(offer, translate)
    : offer.interval === "month" ? translate("app.period.mo") : offer.interval === "year" ? translate("app.period.yr") : formatBillingPeriod(offer, translate)
  return `${amount}/${period}`
}

export function resolveUpgradeTiers(kind: PlanCapacityKind, summary?: PlanCapacityRef | null, offers?: readonly BillingOffer[]): PlanUpgradeTier[] {
  if (!summary || summary.isFounder || isSelfHostedPlan(summary.plan)) return []
  const currentId = summary.plan?.id.toLowerCase() ?? null
  if (offers !== undefined) {
    const eligible = offers
      .filter((offer) => tierLimit(offer, kind) > summary.limit && offer.plan.id.toLowerCase() !== currentId)
      .sort((a, b) => tierLimit(a, kind) - tierLimit(b, kind))
    const byPlan = new Map<string, BillingOffer>()
    for (const offer of eligible) {
      const key = offer.plan.id.toLowerCase()
      const prev = byPlan.get(key)
      if (!prev || (!isMonthly(prev) && isMonthly(offer))) byPlan.set(key, offer)
    }
    return [...byPlan.values()].map((offer) => ({
      id: offer.plan.id,
      displayName: offer.plan.displayName,
      botLimit: offer.botLimit,
      machineLimit: offer.machineLimit,
      priceLabel: formatOfferCompactPrice(offer),
    }))
  }
  if (currentId === "house") return []
  return FALLBACK_TIERS.filter((tier) => tierLimit(tier, kind) > summary.limit && tier.id !== currentId)
}

export const canUpgradePlan = (kind: PlanCapacityKind, summary?: PlanCapacityRef | null, offers?: readonly BillingOffer[]): boolean =>
  resolveUpgradeTiers(kind, summary, offers).length > 0
