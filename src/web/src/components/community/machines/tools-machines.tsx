"use client"

import { isPresenceOnline } from "@alook/shared"
import { getClientPlatform, isDesktop } from "@alook/shared/mode"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useConversationActivity } from "@/contexts/view-activity"
import { useLocalDaemonState } from "@/hooks/community/use-desktop-local-daemon"
import { useCommunityViewSource } from "@/hooks/community/use-community-view-source"
import { useMachines } from "@/hooks/community/use-machines"
import { machineName } from "@/lib/community/bots/machine-name"
import { MachineAutostart } from "./machine-autostart"
import { MachinePhonePreview } from "./machine-phone-preview"
import { startupAccess } from "./tools-access"
import { PhoneAction } from "./tools-menu"

export function ToolMachines({ owner, phone, startup }: { owner: string; phone: boolean; startup: boolean }) {
  const active = useConversationActivity()
  const { online } = useCommunityViewSource("machine-tools")
  const local = useLocalDaemonState()
  const { machines, isPending, isError, refetch } = useMachines()
  const canPreview = !phone && getClientPlatform() === "desktop"
  const rows = machines.map(machine => {
    const name = machineName(machine)
    if (startup) {
      const access = startupAccess(machine, owner, local.localMachines)
      return access ? <Card className="flex-row items-center justify-between p-4" key={machine.id}>
        <span className="min-w-0 truncate font-medium">{name}</span>
        <MachineAutostart ownerUserId={owner} machineId={machine.id} name={name} remote={access.remoteStartup} />
      </Card> : null
    }
    if (machine.platform !== "android") return null
    const connected = isPresenceOnline(machine.status)
    return <Card key={machine.id} className="gap-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate font-medium">{name}</span>
        <span className="text-xs text-muted-foreground">{connected ? "Online" : "Offline"}</span>
      </div>
      {active && online && connected && canPreview && <MachinePhonePreview machineId={machine.id} ownerUserId={owner} machineName={name} />}
    </Card>
  }).filter(Boolean)
  if (startup && !isDesktop()) return <p className="text-sm text-muted-foreground">Open Settings → Startup in the Alook desktop app to manage your computer and connected Linux machines.</p>
  return <>
    {!startup && <div className="flex flex-col items-start gap-3">
      <p className="text-sm text-muted-foreground">{phone
        ? "Start phone control on a virtual display. Share it with your own desktop until you stop or lock the phone."
        : "In Alook on Android, open Machines → Phone control. Start a virtual display, then share it from Live screen. View it here on a computer."}</p>
      {phone && <div className="flex flex-wrap gap-2">
        <PhoneAction tool="control">Phone control</PhoneAction>
        <PhoneAction tool="preview">Share virtual display</PhoneAction>
      </div>}
    </div>}
    {isPending ? <Skeleton className="h-20 w-full" /> : isError ? (
      <Button className="self-start" variant="outline" onClick={() => void refetch()}>Retry loading machines</Button>
    ) : !online ? <p role="status">Reconnect to manage your machines.</p> : rows.length ? rows :
      <p className="text-sm text-muted-foreground">{startup ? "Connect this computer or an online Linux machine to manage startup." : "Connect your Android phone to see it here."}</p>}
  </>
}
