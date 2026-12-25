"use client"

import type { BillingSummary } from "@alook/shared"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { useT } from "@/lib/i18n"

export function FounderPlanChangeDialog({ offer, busy, confirmDisabled = false, onCancel, onConfirm }: {
  offer: BillingSummary["offers"][number] | null
  busy: boolean
  confirmDisabled?: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const t = useT()
  return <Dialog open={offer !== null} onOpenChange={(open) => { if (!open && !busy) onCancel() }}>
    <DialogContent className="sm:max-w-md" showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>{t("app.billing.leaveFounder", { plan: offer?.plan.displayName ?? "" })}</DialogTitle>
        <DialogDescription>{t("app.billing.leaveFounderDesc")}</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={onCancel}>{t("app.billing.keepFounder")}</Button>
        <Button disabled={busy || confirmDisabled} onClick={onConfirm}>{busy ? t("app.opening") : t("app.billing.checkout")}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
