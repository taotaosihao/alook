"use client"

import { PresenceStatus } from "../presence-status"
import { useMemo, useState, type ReactNode } from "react"
import { ArrowUp, Check, Copy, Loader2, Monitor, MoreVertical, Pause, Play } from "@/components/icons/lucide";
import { isPresenceOnline } from "@alook/shared"
import { Card } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip"
import { useHoverCapable } from "@/hooks/use-hover-capable"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu"
import { toast } from "sonner"
import { copyTextToClipboard } from "@/lib/clipboard"
import { timeAgo } from "@/lib/time"
import { machineName } from "@/lib/community/bots/machine-name"
import { runtimeLabel } from "@/lib/community/bots/runtime-label"
import { buildRuntimeFixPrompt } from "@/lib/community/fix-prompt"
import { tid } from "@/lib/community/testids"
import {
  getUpgradableRuntimeIds,
  type MachineWithOptionalCapabilities,
  type RuntimeUpdateTarget,
} from "@/lib/community/bots/runtime-updates"
import { useT, currentDateLocale } from "@/lib/i18n"
import { MachineRuntimes } from "./machine-runtimes"
import { MachineAutostart } from "./machine-autostart"
import { MachineCloudEnvBadge } from "./machine-cloud-env"
import { MachinePhonePreview } from "./machine-phone-preview"

function MachineCardFrame({ children }: { children: ReactNode }) {
  return <Card data-shell="jewel-case" className="flex flex-col gap-3 p-4">{children}</Card>
}

function formatMachinePlatform(platform?: string | null, arch?: string | null): string {
  const os = platform === "darwin" ? "macOS" : platform === "win32" ? "Windows" : platform === "linux" ? "Linux" : platform === "android" ? "Android" : platform || ""
  const cpu = platform === "darwin" && arch === "arm64" ? "Apple Silicon" : arch === "x64" ? "Intel / x64" : arch || ""
  return [os, cpu].filter(Boolean).join(" · ")
}

export function MachineCard({
  machine,
  onDelete,
  autostartOwnerId,
  remoteStartup,
  phonePreviewOwnerId,
  onReconnect,
  reconnecting = false,
  onUpdate,
  updating = false,
  onStop,
  stopping = false,
  onRefresh,
  refreshing = false,
  latestRuntimeVersions,
  onTriggerRuntimeUpdate,
  onTriggerMachineRuntimeUpdates,
  onWakeCloudEnv,
  wakingCloudEnv = false,
  onSuspendCloudEnv,
  suspendingCloudEnv = false,
  onConfigureCloudEnv,
  onToggleCloudEnvAutoWake,
  togglingCloudEnvAutoWake = false,
}: {
  machine: MachineWithOptionalCapabilities
  onDelete: () => void
  autostartOwnerId?: string
  remoteStartup?: boolean
  phonePreviewOwnerId?: string
  onReconnect: () => void
  reconnecting?: boolean
  onUpdate?: () => void
  updating?: boolean
  onStop?: () => void
  stopping?: boolean
  onRefresh?: () => void
  refreshing?: boolean
  latestRuntimeVersions?: Readonly<Record<string, string | null>>
  onTriggerRuntimeUpdate?: (input: RuntimeUpdateTarget) => unknown | Promise<unknown>
  onTriggerMachineRuntimeUpdates?: (machineId: string, runtimeIds: readonly string[]) => unknown | Promise<unknown>
  onWakeCloudEnv?: () => void
  wakingCloudEnv?: boolean
  onSuspendCloudEnv?: () => void
  suspendingCloudEnv?: boolean
  onConfigureCloudEnv?: () => void
  onToggleCloudEnvAutoWake?: () => void
  togglingCloudEnvAutoWake?: boolean
}) {
  const t = useT()
  const [copiedFixPrompt, setCopiedFixPrompt] = useState(false)
  const [updatingClis, setUpdatingClis] = useState(false)
  const isOnline = isPresenceOnline(machine.status)
  const upgradableRuntimeIds = useMemo(
    () => getUpgradableRuntimeIds(machine, latestRuntimeVersions),
    [machine, latestRuntimeVersions],
  )
  const showUpdateClisButton = upgradableRuntimeIds.length > 0 && Boolean(onTriggerMachineRuntimeUpdates)
  const updateClisLabel = updatingClis
    ? t("machines.updating")
    : upgradableRuntimeIds.length === 1
      ? t("machines.updateAgent")
      : t("machines.updateAgents", { count: upgradableRuntimeIds.length })
  const handleUpdateClis = async () => {
    if (!onTriggerMachineRuntimeUpdates || upgradableRuntimeIds.length === 0 || updatingClis) return
    setUpdatingClis(true)
    try {
      await onTriggerMachineRuntimeUpdates(machine.id, upgradableRuntimeIds)
    } finally {
      setUpdatingClis(false)
    }
  }
  const lastSeenLabel = useMemo(
    () => machine.lastSeenAt === undefined ? t("machines.checkingLastSeen") : machine.lastSeenAt ? t("machines.lastSeen", { time: timeAgo(machine.lastSeenAt) }) : t("machines.neverConnected"),
    [machine.lastSeenAt, t]
  )
  const platformLabel = formatMachinePlatform(machine.platform, machine.arch)
  const displayName = machineName(machine)
  const copyLastRuntimeErrorPrompt = async () => {
    const requested = machine.lastRuntimeError?.requested?.trim() || null
    const prompt = buildRuntimeFixPrompt({
      runtimeLabel: requested ? runtimeLabel(requested) : "your AI agent",
      runtimeId: requested,
      machineName: displayName,
      error: machine.lastRuntimeError
        ? `Needed ${requested ? runtimeLabel(requested) : "an AI agent"}, found: ${machine.lastRuntimeError.available.length > 0 ? machine.lastRuntimeError.available.map(runtimeLabel).join(", ") : "none"}`
        : null,
    })
    try {
      await copyTextToClipboard(prompt)
      setCopiedFixPrompt(true)
      toast.success(t("machines.fixPromptCopied"))
    } catch {
      toast.error(t("machines.copyFailed"))
    }
  }
  const hoverCapable = useHoverCapable()
  const actionsTriggerButton = (
    <Button
      variant="ghost"
      size="icon"
      aria-label={t("machines.actions")}
      data-testid={tid.machineActions(machine.id)}
      className="grid size-11 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground sm:size-8"
    >
      <MoreVertical className="size-4" />
    </Button>
  )
  return (
    <MachineCardFrame>
      <div
        className={
          showUpdateClisButton
            ? "grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-3 sm:grid-cols-[minmax(0,1fr)_auto_auto]"
            : "grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-3"
        }
      >
        <div className="order-1 flex min-w-0 items-start gap-3">
          <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-secondary text-muted-foreground">
            <Monitor className="size-5" />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-[15px] font-medium text-foreground">
                {machineName(machine)}
              </span>
              <PresenceStatus online={isOnline} known={machine.status !== undefined} label={t(machine.status === undefined ? "machines.checking" : isOnline ? "machines.online" : "machines.offline")} />
            </div>
            <span className="truncate text-xs text-muted-foreground">
              {platformLabel}
              {machine.daemonVersion ? `${platformLabel ? " · " : ""}v${machine.daemonVersion}` : ""}
              {(platformLabel || machine.daemonVersion) ? " · " : ""}
              <Tooltip>
                <TooltipTrigger render={<span className="text-xs text-muted-foreground" />}>
                  {lastSeenLabel}
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={4}>
                  {machine.lastSeenAt ? new Date(machine.lastSeenAt).toLocaleString(currentDateLocale()) : "—"}
                </TooltipContent>
              </Tooltip>
            </span>
            {machine.cloudEnv ? <MachineCloudEnvBadge cloudEnv={machine.cloudEnv} /> : null}
            <MachineRuntimes
              runtimes={machine.availableRuntimes}
              machineId={machine.id}
              machineName={displayName}
              machineOnline={isOnline}
              machineCapabilities={machine.capabilities}
              latestVersions={latestRuntimeVersions}
              onTriggerRuntimeUpdate={onTriggerRuntimeUpdate}
              onRefresh={onRefresh}
              refreshing={refreshing}
              suppressEmptyNotice={Boolean(machine.lastRuntimeError)}
            />
            {machine.lastRuntimeError && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/20 bg-destructive/5 p-2 text-xs text-destructive">
                <div className="min-w-0 flex-1">
                  <span className="font-medium">{t("machines.agentNotReady")}</span>
                  <span className="ml-1 text-destructive/80">
                    {t("machines.agentNeeded", {
                      requested: machine.lastRuntimeError.requested ? runtimeLabel(machine.lastRuntimeError.requested) : t("machines.anAgent"),
                      found: machine.lastRuntimeError.available.length > 0
                        ? machine.lastRuntimeError.available.map(runtimeLabel).join(", ")
                        : t("machines.none"),
                    })}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="shrink-0 gap-1.5 border-destructive/30 bg-background/80 text-xs text-foreground hover:bg-background"
                  onClick={() => void copyLastRuntimeErrorPrompt()}
                >
                  {copiedFixPrompt ? <Check className="size-3" aria-hidden /> : <Copy className="size-3" aria-hidden />}
                  {t(copiedFixPrompt ? "machines.copied" : "machines.copyFixPrompt")}
                </Button>
              </div>
            )}
          </div>
        </div>
        {showUpdateClisButton && (
          <div className="order-3 col-span-2 flex justify-end sm:order-2 sm:col-span-1">
            <Button
              type="button"
              size="sm"
              disabled={updatingClis}
              data-testid={tid.machineRuntimeUpdateAllButton(machine.id)}
              className="w-full shrink-0 gap-1.5 sm:w-auto"
              onClick={() => void handleUpdateClis()}
            >
              {updatingClis ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <ArrowUp className="size-3.5" aria-hidden />}
              {updateClisLabel}
            </Button>
          </div>
        )}
        <div className="order-2 justify-self-end sm:order-3">
          <DropdownMenu>
            {hoverCapable ? (
              <Tooltip>
                <DropdownMenuTrigger render={<TooltipTrigger render={actionsTriggerButton} />} />
                <TooltipContent>{t("machines.actions")}</TooltipContent>
              </Tooltip>
            ) : (
              <DropdownMenuTrigger render={actionsTriggerButton} />
            )}
            <DropdownMenuContent align="end">
              {onRefresh && (isOnline || refreshing) && (
                <DropdownMenuItem
                  data-testid={tid.machineRefresh(machine.id)}
                  onClick={onRefresh}
                  disabled={refreshing || stopping || updating}
                >
                  {t(refreshing ? "machines.restarting" : "machines.restartAction")}
                </DropdownMenuItem>
              )}
              {(onUpdate || updating) && (
                <DropdownMenuItem
                  data-testid={tid.machineUpdate(machine.id)}
                  onClick={updating ? undefined : onUpdate}
                  disabled={updating || refreshing || stopping}
                >
                  {updating ? (
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 className="size-3.5 animate-spin" aria-hidden />
                      {t("machines.updating")}
                    </span>
                  ) : t("machines.updateAction")}
                </DropdownMenuItem>
              )}
              {isOnline ? (
                onStop && (
                  <DropdownMenuItem data-testid={tid.machineStop(machine.id)} onClick={onStop} disabled={stopping || refreshing || updating}>
                    {t(stopping ? "machines.disconnecting" : "machines.disconnectAction")}
                  </DropdownMenuItem>
                )
              ) : (
                <DropdownMenuItem onClick={onReconnect} disabled={refreshing || reconnecting || updating}>
                  {t(reconnecting ? "machines.reconnecting" : "machines.reconnectAction")}
                </DropdownMenuItem>
              )}
              {machine.cloudEnv && onToggleCloudEnvAutoWake ? (
                <DropdownMenuItem
                  data-testid={tid.machineCloudEnvAutoWake(machine.id)}
                  onClick={onToggleCloudEnvAutoWake}
                  disabled={togglingCloudEnvAutoWake || refreshing || updating}
                >
                  {t(machine.cloudEnv.onDemandWake ? "machines.cloudEnvDisableAutoWake" : "machines.cloudEnvEnableAutoWake")}
                </DropdownMenuItem>
              ) : null}
              {onConfigureCloudEnv ? (
                <DropdownMenuItem
                  data-testid={tid.machineCloudEnvConfigure(machine.id)}
                  onClick={onConfigureCloudEnv}
                  disabled={refreshing || updating}
                >
                  {t(machine.cloudEnv ? "machines.cloudEnvManageAction" : "machines.cloudEnvLinkAction")}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem onClick={onDelete} disabled={refreshing || updating} className="text-destructive">
                {t("machines.delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {(autostartOwnerId || (!isOnline && !refreshing && !updating) || (machine.cloudEnv && isOnline && onSuspendCloudEnv && !refreshing && !updating)) ? (
        <div className="flex flex-wrap justify-end gap-2">
          {autostartOwnerId ? <MachineAutostart remote={remoteStartup} machineId={machine.id} ownerUserId={autostartOwnerId} name={displayName} /> : null}
          {machine.cloudEnv && isOnline && onSuspendCloudEnv && !refreshing && !updating ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={suspendingCloudEnv || stopping}
              data-testid={tid.machineCloudEnvSuspend(machine.id)}
              className="gap-1.5"
              onClick={onSuspendCloudEnv}
            >
              {suspendingCloudEnv ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Pause className="size-3.5" aria-hidden="true" />}
              {t(suspendingCloudEnv ? "machines.cloudEnvSuspending" : "machines.cloudEnvSuspend")}
            </Button>
          ) : null}
          {machine.cloudEnv && !isOnline && onWakeCloudEnv && !refreshing && !updating ? (
            <Button
              variant="default"
              size="sm"
              disabled={wakingCloudEnv || reconnecting}
              data-testid={tid.machineCloudEnvWake(machine.id)}
              className="gap-1.5"
              onClick={onWakeCloudEnv}
            >
              {wakingCloudEnv ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Play className="size-3.5" aria-hidden="true" />}
              {t(wakingCloudEnv ? "machines.cloudEnvStarting" : "machines.cloudEnvStart")}
            </Button>
          ) : null}
          {!isOnline && !refreshing && !updating ? <Button
            variant="secondary"
            size="sm"
            disabled={reconnecting}
            data-onboarding-target="reconnect-machine"
            data-onboarding-id={machine.id}
            data-reconnecting={reconnecting ? "true" : undefined}
            onClick={onReconnect}
          >
            {reconnecting ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
            {t(reconnecting ? "machines.reconnecting" : "machines.reconnect")}
          </Button> : null}
        </div>
      ) : null}
      {phonePreviewOwnerId && machine.platform === "android" && isOnline ? (
        <MachinePhonePreview
          key={JSON.stringify([phonePreviewOwnerId, machine.id])}
          ownerUserId={phonePreviewOwnerId}
          machineId={machine.id}
          machineName={displayName}
        />
      ) : null}
    </MachineCardFrame>
  )
}
