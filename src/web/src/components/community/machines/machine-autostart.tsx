"use client"

import { useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { useDaemonAutostart } from "@/hooks/community/use-daemon-autostart"
import { tid } from "@/lib/community/testids"
import { useT } from "@/lib/i18n"

export function MachineAutostart({ machineId, ownerUserId, name, remote = false }: { remote?: boolean; machineId: string; ownerUserId: string; name: string }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const labelId = useId()
  const { status, error, pending, change, refresh } = useDaemonAutostart(machineId, ownerUserId, open, remote)
  const on = Boolean(status?.installed && status.enabled)
  const issue = error ?? (status?.supported ? status.issue : null)
  return (
    <>
      <Button variant="ghost" size="sm" data-testid={tid.machineAutostart(machineId)} onClick={() => setOpen(true)}>{t("autostart.title")}</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent data-testid={tid.machineAutostartDialog}>
          <DialogHeader>
            <DialogTitle>{t("autostart.title")}</DialogTitle>
            <DialogDescription>{t("autostart.desc", { name })}</DialogDescription>
          </DialogHeader>
          <div className="flex min-h-24 flex-col gap-4 py-4">
            {!status && !error ? <Skeleton className="h-16 w-full" /> : null}
            {status && !status.supported ? (
              <p className="text-sm text-muted-foreground" data-testid={tid.machineAutostartStatus}>{t("autostart.unsupported")}</p>
            ) : null}
            {status?.supported ? (
              <div className="flex items-center justify-between gap-4">
                <div className="flex min-w-0 flex-col gap-1">
                  <span id={labelId} className="text-sm font-medium">{t("autostart.title")}</span>
                  <span className="text-xs text-muted-foreground" data-testid={tid.machineAutostartStatus}>{t(pending ? "autostart.saving" : "autostart.note")}</span>
                </div>
                <Switch
                  aria-labelledby={labelId}
                  checked={on}
                  disabled={pending}
                  data-testid={tid.machineAutostartSwitch}
                  onCheckedChange={(checked) => { void change(!checked ? "disable" : status.installed ? "enable" : "install") }}
                />
              </div>
            ) : null}
            {issue ? (
              <div className="flex flex-col items-start gap-2">
                <div role="alert" className="flex flex-col gap-1 text-sm text-destructive">
                  <p>{t("autostart.problem")}</p>
                  <p className="wrap-anywhere text-xs">{issue}</p>
                </div>
                {status?.supported && status.issue && status.installed ? (
                  <Button variant="outline" className="h-11 sm:h-9" disabled={pending} data-testid={tid.machineAutostartInstall} onClick={() => { void change("install") }}>{t("autostart.repair")}</Button>
                ) : !status ? (
                  <Button variant="outline" className="h-11 sm:h-9" disabled={pending} onClick={refresh}>{t("autostart.retry")}</Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
