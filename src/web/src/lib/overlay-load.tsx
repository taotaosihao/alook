"use client"

import type { ReactNode } from "react"
import type { LoadControl } from "./lazy-feedback"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { useT } from "@/lib/i18n"

export function LoadingOverlay({ dismiss, children }: { dismiss: () => void; children: ReactNode }) {
  const t = useT()
  return (
    <Dialog open onOpenChange={open => { if (!open) dismiss() }}>
      <DialogContent showCloseButton={false} className="p-1">
        <DialogTitle className="sr-only">{t("app.load.title")}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  )
}

export function overlayLoad(dismiss: () => void, active = true): LoadControl {
  return {
    active,
    dismiss,
    wrapStatus: status => <LoadingOverlay dismiss={dismiss}>{status}</LoadingOverlay>,
  }
}
