"use client"

import type { MachineSummary } from "@/hooks/community/use-machines"
import { machineName } from "@/lib/community/bots/machine-name"
import { useT } from "@/lib/i18n"
import { tid } from "@/lib/community/testids"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog"

export function MachineRefreshDialog({ machine, onOpenChange, onConfirm }: {
  machine: MachineSummary | null
  onOpenChange: (open: boolean) => void
  onConfirm: (machine: MachineSummary) => void
}) {
  const t = useT()
  return (
    <AlertDialog open={Boolean(machine)} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("machines.restartTitle", { name: machine ? machineName(machine) : t("machines.machineWord") })}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("machines.restartDesc")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("machines.cancel")}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" data-testid={tid.machineRefreshConfirm} onClick={() => machine && onConfirm(machine)}>
            {t("machines.restart")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
