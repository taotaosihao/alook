"use client"

import { useId, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import type { CommunityMachineCloudEnv } from "@alook/shared"
import { Box, Loader2 } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { toast } from "sonner"
import { getErrorMessage } from "@/lib/api/client"
import { machineName } from "@/lib/community/bots/machine-name"
import type { MachineSummary } from "@/lib/community/bots/machines"
import { useCommunityMutationOrigin } from "@/hooks/community/community-origin"
import { useCommunityViewSource } from "@/hooks/community/use-community-view-source"
import { communityKeys } from "@/lib/query-keys"
import { useT } from "@/lib/i18n"

type CloudEnvPendingKind = "wake" | "suspend" | "toggle"

export function MachineCloudEnvBadge({ cloudEnv }: { cloudEnv: CommunityMachineCloudEnv }) {
  const t = useT()
  return (
    <span className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-md border border-border/80 bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">
      <Box className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="truncate">{t("machines.cloudEnvBadge", { name: cloudEnv.externalName || cloudEnv.externalId })}</span>
      {cloudEnv.onDemandWake ? (
        <span className="shrink-0 text-muted-foreground">· {t("machines.cloudEnvAutoWakeTag")}</span>
      ) : null}
    </span>
  )
}

function MachineCloudEnvForm({
  machine,
  onClose,
  onSave,
  onUnlink,
}: {
  machine: MachineSummary
  onClose: () => void
  onSave: (machine: MachineSummary, input: { externalId: string; externalName: string; onDemandWake: boolean }) => Promise<boolean>
  onUnlink: (machine: MachineSummary) => Promise<boolean>
}) {
  const t = useT()
  const existing = machine.cloudEnv
  const [externalId, setExternalId] = useState(existing?.externalId ?? "")
  const [externalName, setExternalName] = useState(existing?.externalName ?? "")
  const [onDemandWake, setOnDemandWake] = useState(existing?.onDemandWake ?? true)
  const [submitting, setSubmitting] = useState(false)
  const sandboxIdInputId = useId()
  const sandboxNameInputId = useId()
  const autoWakeLabelId = useId()

  const trimmedId = externalId.trim()
  const handleSave = async () => {
    if (!trimmedId || submitting) return
    setSubmitting(true)
    try {
      const ok = await onSave(machine, {
        externalId: trimmedId,
        externalName: externalName.trim() || trimmedId,
        onDemandWake,
      })
      if (ok) onClose()
    } finally {
      setSubmitting(false)
    }
  }

  const handleUnlink = async () => {
    if (!existing || submitting) return
    setSubmitting(true)
    try {
      const ok = await onUnlink(machine)
      if (ok) onClose()
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("machines.cloudEnvDialogTitle")}</DialogTitle>
        <DialogDescription>
          {t("machines.cloudEnvDialogDesc", { name: machineName(machine) })}
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-4 py-2">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={sandboxIdInputId} className="text-xs font-medium text-foreground">
            {t("machines.cloudEnvSandboxIdLabel")}
          </label>
          <Input
            id={sandboxIdInputId}
            value={externalId}
            onChange={(event) => setExternalId(event.target.value)}
            placeholder={t("machines.cloudEnvSandboxIdPlaceholder")}
            disabled={submitting}
            autoComplete="off"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={sandboxNameInputId} className="text-xs font-medium text-foreground">
            {t("machines.cloudEnvSandboxNameLabel")}
          </label>
          <Input
            id={sandboxNameInputId}
            value={externalName}
            onChange={(event) => setExternalName(event.target.value)}
            placeholder={t("machines.cloudEnvSandboxNamePlaceholder")}
            disabled={submitting}
            autoComplete="off"
          />
        </div>
        <div className="flex items-start justify-between gap-4 pt-1">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span id={autoWakeLabelId} className="text-sm font-medium text-foreground">
              {t("machines.cloudEnvAutoWakeLabel")}
            </span>
            <span className="text-xs leading-relaxed text-muted-foreground">
              {t("machines.cloudEnvAutoWakeDesc")}
            </span>
          </div>
          <Switch
            aria-labelledby={autoWakeLabelId}
            checked={onDemandWake}
            disabled={submitting}
            onCheckedChange={setOnDemandWake}
          />
        </div>
      </div>
      <DialogFooter className="flex-row items-center justify-between gap-2 sm:justify-between">
        <div>
          {existing ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive"
              disabled={submitting}
              onClick={() => { void handleUnlink() }}
            >
              {t("machines.cloudEnvUnlink")}
            </Button>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" disabled={submitting} onClick={onClose}>
            {t("machines.cancel")}
          </Button>
          <Button type="button" size="sm" disabled={!trimmedId || submitting} onClick={() => { void handleSave() }}>
            {submitting ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
            {t(submitting ? "machines.cloudEnvSaving" : "machines.cloudEnvSave")}
          </Button>
        </div>
      </DialogFooter>
    </>
  )
}

export function MachineCloudEnvDialog({
  machine,
  onOpenChange,
  onSave,
  onUnlink,
}: {
  machine: MachineSummary | null
  onOpenChange: (open: boolean) => void
  onSave: (machine: MachineSummary, input: { externalId: string; externalName: string; onDemandWake: boolean }) => Promise<boolean>
  onUnlink: (machine: MachineSummary) => Promise<boolean>
}) {
  return (
    <Dialog open={Boolean(machine)} onOpenChange={onOpenChange}>
      <DialogContent data-testid="machine-cloud-env-dialog" className="sm:max-w-md">
        {machine ? (
          <MachineCloudEnvForm
            key={`${machine.id}:${machine.cloudEnv?.externalId ?? ""}:${machine.cloudEnv?.onDemandWake ?? ""}`}
            machine={machine}
            onClose={() => onOpenChange(false)}
            onSave={onSave}
            onUnlink={onUnlink}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

export function useMachineCloudEnvActions(
  origin: ReturnType<typeof useCommunityMutationOrigin>,
  source: ReturnType<typeof useCommunityViewSource>,
) {
  const t = useT()
  const queryClient = useQueryClient()
  const [pending, setPending] = useState<ReadonlyMap<string, CloudEnvPendingKind>>(() => new Map())

  const setMachinePending = (machineId: string, kind: CloudEnvPendingKind | null) => {
    setPending((current) => {
      const next = new Map(current)
      if (kind === null) next.delete(machineId)
      else next.set(machineId, kind)
      return next
    })
  }

  const wake = async (machine: MachineSummary) => {
    if (!machine.cloudEnv || pending.has(machine.id)) return
    const assert = source.capture()
    const token = origin.begin().token
    assert()
    setMachinePending(machine.id, "wake")
    try {
      const result = await origin.request<{ ok: boolean; action?: string }>(
        token,
        `/api/community/machines/${machine.id}/cloud-env/wake`,
        { method: "POST", assertActive: assert },
      )
      assert()
      toast.success(t(result.action === "noop" ? "machines.cloudEnvAlreadyRunning" : "machines.cloudEnvWakeRequested"))
      void queryClient.invalidateQueries({ queryKey: communityKeys.machines(), exact: true })
    } catch (error) {
      try { assert() } catch { return }
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        toast.error(getErrorMessage(error, t("machines.cloudEnvWakeError")))
      }
    } finally {
      setMachinePending(machine.id, null)
    }
  }

  const suspend = async (machine: MachineSummary) => {
    if (!machine.cloudEnv || pending.has(machine.id)) return
    const assert = source.capture()
    const token = origin.begin().token
    assert()
    setMachinePending(machine.id, "suspend")
    try {
      const result = await origin.request<{ ok: boolean; action?: string }>(
        token,
        `/api/community/machines/${machine.id}/cloud-env/suspend`,
        { method: "POST", assertActive: assert },
      )
      assert()
      toast.success(t(result.action === "noop" ? "machines.cloudEnvAlreadySuspended" : "machines.cloudEnvSuspendRequested"))
      void queryClient.invalidateQueries({ queryKey: communityKeys.machines(), exact: true })
    } catch (error) {
      try { assert() } catch { return }
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        toast.error(getErrorMessage(error, t("machines.cloudEnvSuspendError")))
      }
    } finally {
      setMachinePending(machine.id, null)
    }
  }

  const save = async (
    machine: MachineSummary,
    input: { externalId: string; externalName: string; onDemandWake: boolean },
  ): Promise<boolean> => {
    const assert = source.capture()
    const token = origin.begin().token
    assert()
    try {
      await origin.request<{ cloudEnv: CommunityMachineCloudEnv }>(
        token,
        `/api/community/machines/${machine.id}/cloud-env`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider: "instabox",
            externalId: input.externalId,
            externalName: input.externalName,
            onDemandWake: input.onDemandWake,
          }),
          assertActive: assert,
        },
      )
      assert()
      await queryClient.invalidateQueries({ queryKey: communityKeys.machines(), exact: true })
      toast.success(t("machines.cloudEnvSaved"))
      return true
    } catch (error) {
      try { assert() } catch { return false }
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        toast.error(getErrorMessage(error, t("machines.cloudEnvSaveError")))
      }
      return false
    }
  }

  const unlink = async (machine: MachineSummary): Promise<boolean> => {
    const assert = source.capture()
    const token = origin.begin().token
    assert()
    try {
      await origin.request<{ removed: boolean }>(
        token,
        `/api/community/machines/${machine.id}/cloud-env`,
        { method: "DELETE", assertActive: assert },
      )
      assert()
      await queryClient.invalidateQueries({ queryKey: communityKeys.machines(), exact: true })
      toast.success(t("machines.cloudEnvUnlinked"))
      return true
    } catch (error) {
      try { assert() } catch { return false }
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        toast.error(getErrorMessage(error, t("machines.cloudEnvUnlinkError")))
      }
      return false
    }
  }

  const toggleAutoWake = async (machine: MachineSummary) => {
    if (!machine.cloudEnv || pending.has(machine.id)) return
    const nextEnabled = !machine.cloudEnv.onDemandWake
    const assert = source.capture()
    const token = origin.begin().token
    assert()
    setMachinePending(machine.id, "toggle")
    try {
      await origin.request<{ cloudEnv: CommunityMachineCloudEnv }>(
        token,
        `/api/community/machines/${machine.id}/cloud-env`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider: machine.cloudEnv.provider,
            externalId: machine.cloudEnv.externalId,
            externalName: machine.cloudEnv.externalName,
            onDemandWake: nextEnabled,
          }),
          assertActive: assert,
        },
      )
      assert()
      await queryClient.invalidateQueries({ queryKey: communityKeys.machines(), exact: true })
      toast.success(t(nextEnabled ? "machines.cloudEnvAutoWakeEnabled" : "machines.cloudEnvAutoWakeDisabled"))
    } catch (error) {
      try { assert() } catch { return }
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        toast.error(getErrorMessage(error, t("machines.cloudEnvSaveError")))
      }
    } finally {
      setMachinePending(machine.id, null)
    }
  }

  return { pending, wake, suspend, save, unlink, toggleAutoWake }
}
