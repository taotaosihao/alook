"use client"

import { useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog"
import { Switch } from "@/components/ui/switch"
import { Skeleton } from "@/components/ui/skeleton"
import { useDaemonAutostart } from "@/hooks/community/use-daemon-autostart"
import { tid } from "@/lib/community/testids"

export function MachineAutostart({ machineId, ownerUserId, name, remote = false }: { remote?: boolean; machineId: string; ownerUserId: string; name: string }) {
  const [open, setOpen] = useState(false)
  const labelId = useId()
  const { status, error, pending, change, refresh } = useDaemonAutostart(machineId, ownerUserId, open, remote)
  const issue = error || status?.issue
  return (
    <>
      <Button variant="ghost" size="sm" data-testid={tid.machineAutostart(machineId)} onClick={() => setOpen(true)}>Startup</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent data-testid={tid.machineAutostartDialog}>
          <DialogHeader>
            <DialogTitle>Alook startup</DialogTitle>
            <DialogDescription>{name} · {remote ? "Manage startup on this Linux machine." : "Keep this computer connected after you sign in."}</DialogDescription>
          </DialogHeader>
          <div className="flex min-h-24 flex-col gap-4 py-4">
            {!status && !issue ? <Skeleton className="h-16 w-full" /> : null}
            {status ? (
              <>
                <p className="text-sm text-muted-foreground" data-testid={tid.machineAutostartStatus}>
                  {!status.supported ? "Startup isn't available on this platform." : !status.installed ? "Startup is not installed." : status.enabled ? "Startup is enabled." : "Startup is installed and turned off."}
                </p>
                {status.supported && status.installed ? (
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex min-w-0 flex-col gap-1">
                      <span id={labelId} className="text-sm font-medium">{status.provider === "systemd" ? "Start Alook with the user service" : "Start Alook at sign-in"}</span>
                      <span className="text-xs text-muted-foreground">{status.provider === "xdg" ? "Runs when your Linux desktop session starts." : "Reconnects this machine using its saved connection."}</span>
                    </div>
                    <Switch aria-labelledby={labelId} checked={status.enabled} disabled={pending} data-testid={tid.machineAutostartSwitch} onCheckedChange={checked => { void change(checked ? "enable" : "disable") }} />
                  </div>
                ) : null}
                {status.supported ? <p className="text-xs text-muted-foreground">{status.provider === "systemd" ? "Changes apply the next time the user service starts." : "Changes apply to future sign-ins."} Current connections continue.</p> : null}
              </>
            ) : null}
            {issue ? <p role="alert" className="text-sm text-destructive">{issue}</p> : null}
          </div>
          <DialogFooter>
            <Button variant="ghost" disabled={pending} onClick={refresh}>Refresh status</Button>
            {status?.supported && (!status.installed || status.issue) ? <Button disabled={pending} data-testid={tid.machineAutostartInstall} onClick={() => { void change("install") }}>{pending ? "Installing…" : status.installed ? "Repair startup" : "Install startup"}</Button> : null}
            {status?.supported && status.installed ? <Button variant="outline" disabled={pending} data-testid={tid.machineAutostartUninstall} onClick={() => { void change("uninstall") }}>{pending ? "Updating…" : "Uninstall startup"}</Button> : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
