"use client"

import { createStore, useAtom, useCreateAtom } from "@tanstack/react-store";
import { useQueryClient } from "@tanstack/react-query"
import { communityKeys } from "@/lib/query-keys"
import { isAbortError } from "@/lib/errors"
import { runtimeLabel } from "@/lib/community/bots/runtime-label"

import { useEffect, useMemo } from "react"
import { useCommunityViewSource } from "@/hooks/community/use-community-view-source"
import { toast } from "sonner"
import { toastApiError } from "@/lib/api/client"
import { WifiOff } from "@/components/icons/lucide"
import { CommunitySheet } from "@/components/community/shell/community-sheet"
import { Button } from "@/components/ui/button"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  type AvatarDraft,
  isPhotoAvatarUrl,
} from "@/components/avatar"
import { serializeBeamSeed, parseBeamSeed } from "@/lib/avatar/seed-url"
import { useAvatarDraftPreview } from "@/hooks/use-avatar-draft-preview"
import { useUpdateBot, useUploadBotAvatar, type BotSummary } from "@/hooks/community/use-bots"
import { useMachines } from "@/hooks/community/use-machines"
import { useUiHandlers } from "@/stores/community"
import { BotAllowedDevicesField, BotFormFields, BotRemoteMachinesField } from "./bot-form-fields"
import { BotRuntimeFields } from "./bot-runtime-fields"
import { validateBotModel } from "./bot-form-validation"
import { randomBotName } from "@/lib/community/bots/bot-random-name"
import { normalizeRuntimes } from "@/lib/community/bots/machines"
import { isPresenceOnline, requiresExplicitModel, type ReasoningEffort } from "@alook/shared"
import { useT } from "@/lib/i18n"

function draftFromBot(bot: BotSummary): AvatarDraft {
  if (isPhotoAvatarUrl(bot.image)) return { kind: "photo", file: null, previewUrl: bot.image! }
  // A stored beam seed persists; a legacy `avatar:{shape…}` config or null
  // falls back to a beam seeded by the bot id.
  return { kind: "procedural", image: parseBeamSeed(bot.image) ? bot.image! : serializeBeamSeed(bot.id) }
}

type EditBotBaseline = {
  botId: string
  name: string
  description: string
  model: string | null
  reasoningEffort: ReasoningEffort | null
  runtime: string
  allowRemoteMachines: boolean
  allowedMachineIds: string[]
  avatarDraft: AvatarDraft
}

function isStringListEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  const sortedLeft = [...left].sort()
  const sortedRight = [...right].sort()
  return sortedLeft.every((value, index) => value === sortedRight[index])
}

function isAvatarDraftEqual(left: AvatarDraft, right: AvatarDraft): boolean {
  if (left.kind !== right.kind) return false
  if (left.kind === "procedural" && right.kind === "procedural") {
    return left.image === right.image
  }
  if (left.kind === "photo" && right.kind === "photo") {
    return left.file === right.file && left.previewUrl === right.previewUrl
  }
  return false
}

export function EditBotSheet({
  bot,
  open,
  onOpenChange,
  onOpenMachines,
}: {
  // Nullable — the caller (`bot-list.tsx`) keeps this sheet mounted at all
  // times so the open/close transition always has a "closed" state to
  // animate from (mounting it fresh already-open, like the old
  // `{editing && <EditBotSheet .../>}` gate did, skips the enter animation
  // entirely). `bot` is only null before the first-ever edit.
  bot: BotSummary | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onOpenMachines?: (machineId?: string) => void
}) {
  const t = useT()
  const uiHandlers = useUiHandlers()
  const source = useCommunityViewSource("edit-bot:" + (bot?.id ?? "none"), open && !!bot)
  const client = useQueryClient()
  const handleOpenChange = (next: boolean) => { if (!next) source.retire(); onOpenChange(next) }
  const [name, setName] = useAtom(useCreateAtom(bot?.name ?? ""))
  const [description, setDescription] = useAtom(useCreateAtom(bot?.description ?? ""))
  const [model, setModel] = useAtom(useCreateAtom<string | null>(bot?.modelName ?? null))
  const [reasoningEffort, setReasoningEffort] = useAtom(useCreateAtom<ReasoningEffort | null>(bot?.reasoningEffort ?? null))
  const [runtime, setRuntime] = useAtom(useCreateAtom(bot?.runtime ?? ""))
  const [allowRemoteMachines, setAllowRemoteMachines] = useAtom(useCreateAtom(bot?.allowRemoteMachines ?? true))
  const [allowedMachineIds, setAllowedMachineIds] = useAtom(useCreateAtom<string[]>(bot?.allowedMachineIds ?? []))
  const [confirmProviderSwitch, setConfirmProviderSwitch] = useAtom(useCreateAtom(false))
  const [nameError, setNameError] = useAtom(useCreateAtom<string | undefined>(undefined))
  const [avatarDraft, setAvatarDraft] = useAtom(useCreateAtom<AvatarDraft>(((): AvatarDraft =>
    bot ? draftFromBot(bot) : { kind: "procedural", image: serializeBeamSeed("initial") })()))
  const [baseline, setBaseline] = useAtom(useCreateAtom<EditBotBaseline | null>(((): EditBotBaseline | null =>
    bot
      ? {
          botId: bot.id,
          name: bot.name,
          description: bot.description ?? "",
          model: bot.modelName ?? null,
          reasoningEffort: bot.reasoningEffort ?? null,
          runtime: bot.runtime,
          allowRemoteMachines: bot.allowRemoteMachines ?? true,
          allowedMachineIds: bot.allowedMachineIds ?? [],
          avatarDraft: draftFromBot(bot),
        }
      : null)()))
  useAvatarDraftPreview(avatarDraft)
  const update = useUpdateBot()
  const uploadBotAvatar = useUploadBotAvatar()
  const { machines } = useMachines()
  const selectedMachine = machines.find((machine) => machine.id === bot?.machineId)
  const machineOffline = Boolean(selectedMachine && !isPresenceOnline(selectedMachine.status))
  const runtimeOptions = useMemo(() => {
    const options = normalizeRuntimes(selectedMachine, runtime)
    if (runtime && !options.some((option) => option.id === runtime)) {
      options.push({ id: runtime, unhealthy: true })
    }
    return options
  }, [selectedMachine, runtime])

  // Re-sync the form fields from `bot` each time a *new* edit target opens
  // (keyed by id, not by every `bot` reference change — the parent's
  // `editingBot` never resets to null, so this only re-fires when the user
  // actually picks a different bot to edit).
  const initialization = useMemo(() => ({ scope: [source.signal], store: createStore(false) }), [source.signal]).store
  useEffect(() => {
    if (!open || !bot) return
    if (initialization.get()) return
    initialization.setState(() => true)
    const initialAvatar = draftFromBot(bot)
    const initialDescription = bot.description ?? ""
    const initialModel = bot.modelName ?? null
    const initialEffort = bot.reasoningEffort ?? null
    const initialAllowRemote = bot.allowRemoteMachines ?? true
    const initialAllowedMachines = bot.allowedMachineIds ?? []
    setName(bot.name)
    setDescription(initialDescription)
    setModel(initialModel)
    setReasoningEffort(initialEffort)
    setRuntime(bot.runtime)
    setAllowRemoteMachines(initialAllowRemote)
    setAllowedMachineIds(initialAllowedMachines)
    setAvatarDraft(initialAvatar)
    setBaseline({
      botId: bot.id,
      name: bot.name,
      description: initialDescription,
      model: initialModel,
      reasoningEffort: initialEffort,
      runtime: bot.runtime,
      allowRemoteMachines: initialAllowRemote,
      allowedMachineIds: initialAllowedMachines,
      avatarDraft: initialAvatar,
    })
    setNameError(undefined)
    setConfirmProviderSwitch(false)
  }, [open, bot, initialization, setName, setDescription, setModel, setReasoningEffort, setRuntime, setAllowRemoteMachines, setAllowedMachineIds, setAvatarDraft, setBaseline, setNameError, setConfirmProviderSwitch])

  const isSubmitting = update.isPending || uploadBotAvatar.isPending
  const dirty = Boolean(
    open &&
    bot &&
    baseline &&
    baseline.botId === bot.id &&
    (
      name !== baseline.name ||
      description !== baseline.description ||
      model !== baseline.model ||
      reasoningEffort !== baseline.reasoningEffort ||
      runtime !== baseline.runtime ||
      allowRemoteMachines !== baseline.allowRemoteMachines ||
      !isStringListEqual(allowedMachineIds, baseline.allowedMachineIds) ||
      !isAvatarDraftEqual(avatarDraft, baseline.avatarDraft)
    ),
  )

  function updateName(value: string) {
    setName(value)
    if (nameError && value.trim()) setNameError(undefined)
  }

  function shuffleName() {
    setName(randomBotName())
    setNameError(undefined)
  }

  async function performSubmit() {
    if (!bot || ["update-command", "avatar-command"].some((kind) => client.isMutating({ mutationKey: [...communityKeys.bots(), kind], exact: true, predicate: (mutation) => (mutation.state.variables as { input?: { assertActive?: { signal: AbortSignal } } }).input?.assertActive?.signal === source.signal }) > 0)) return
    const assert = source.capture()
    assert()
    if (!name.trim()) {
      setNameError(t("people.bots.nameIsRequired"))
      return
    }
    const modelError = validateBotModel(model, runtime)
    if (modelError) {
      toast.error(modelError)
      return
    }
    const modelChanged = model !== (bot.modelName ?? null)
    const runtimeChanged = runtime !== bot.runtime
    const reasoningEffortChanged = reasoningEffort !== (bot.reasoningEffort ?? null)
    const remoteMachinesChanged = allowRemoteMachines !== (bot.allowRemoteMachines ?? true)
    const allowedMachinesChanged = !isStringListEqual(allowedMachineIds, bot.allowedMachineIds ?? [])
    try {
      // Sequence matters — only attempt the avatar upload AFTER the
      // name/description update resolves, inside the same try block, so a
      // failed field update never triggers an upload.
      const result = await update.mutateAsync({
        assertActive: assert,
        id: bot.id,
        name: name.trim(),
        description: description.trim(),
        image: avatarDraft.kind === "procedural" ? avatarDraft.image : undefined,
        // Only send `model` when it actually changed, so an unrelated edit
        // never triggers a stop-and-rewake.
        ...(modelChanged ? { model } : {}),
        ...(runtimeChanged ? { runtime } : {}),
        ...(reasoningEffortChanged ? { reasoningEffort } : {}),
        ...(remoteMachinesChanged ? { allowRemoteMachines } : {}),
        ...(allowedMachinesChanged ? { allowedMachineIds } : {}),
      })
      assert()
      let avatarFailed = false
      if (avatarDraft.kind === "photo" && avatarDraft.file) {
        try {
          await uploadBotAvatar.mutateAsync({ botId: bot.id, file: avatarDraft.file, assertActive: assert })
          assert()
        } catch (e) {
          try { assert() } catch { return }
          if (isAbortError(e)) return
          avatarFailed = true
          toastApiError(e, t("people.bots.botUpdatedButTheAvatarPhoto"), assert)
        }
      }
      if (!avatarFailed) {
        if ((runtimeChanged || modelChanged) && result.application === "saved_not_applied") {
          toast.success(t("people.bots.aiAgentSettingsSavedAppliesWhen"))
        } else if (runtimeChanged) {
          toast.success(t("people.bots.switchedAiAgentToAgent", { agent: runtimeLabel(runtime) }))
        } else if (modelChanged) {
          toast.success(t("people.bots.modelSavedModel", { model: model ?? t("people.bots.default") }))
        } else if (reasoningEffortChanged) {
          toast.success(
            result.application === "next_turn"
              ? t("people.bots.reasoningEffortSavedAppliesOnThe")
              : t("people.bots.reasoningEffortSavedAppliesWhenThe"),
          )
        } else if (remoteMachinesChanged && !allowRemoteMachines) {
          toast.success(t("people.bots.stoppedThisBotFromWorkingOn"))
        } else {
          toast.success(t("people.bots.botUpdated"))
        }
      }
      assert()
      handleOpenChange(false)
    } catch (e) {
      if (isAbortError(e)) return
      toastApiError(e, t("people.bots.updateFailed"), assert)
    }
  }

  function submit() {
    if (!bot || !dirty) return
    if (!name.trim()) {
      setNameError(t("people.bots.nameIsRequired"))
      return
    }
    const modelError = validateBotModel(model, runtime)
    if (modelError) {
      toast.error(modelError)
      return
    }
    if (runtime !== bot.runtime) {
      setConfirmProviderSwitch(true)
      return
    }
    void performSubmit()
  }

  const handleOpenMachines = (reconnectMachineId?: string) => {
    if (onOpenMachines) {
      onOpenMachines(reconnectMachineId)
      return
    }
    const href = reconnectMachineId
      ? `/c/me/machines?reconnect=${encodeURIComponent(reconnectMachineId)}`
      : "/c/me/machines"
    handleOpenChange(false)
    uiHandlers.cancelPendingNavigation?.()
    uiHandlers.navigatePath?.(href)
  }

  return (
    <>
      <CommunitySheet
        open={open}
        onOpenChange={handleOpenChange}
        dirty={dirty && !isSubmitting}
        title={t("people.bots.editName", { name: bot?.name ?? "bot" })}
        description={t("people.bots.changesApplyOnTheNextReply")}
        bodyClassName="flex flex-col gap-6"
        footer={(requestClose) => (
          <>
            <Button variant="outline" onClick={requestClose}>
              {t("pins.cancel")}
            </Button>
            <Button onClick={submit} disabled={isSubmitting || !bot || !dirty || (requiresExplicitModel(runtime) && !model?.trim())}>
              {update.isPending ? t("pins.saving") : t("people.bots.save")}
            </Button>
          </>
        )}
      >
          <BotFormFields
            avatarDraft={avatarDraft}
            onAvatarChange={setAvatarDraft}
            name={name}
            setName={updateName}
            onShuffle={shuffleName}
            description={description}
            setDescription={setDescription}
            nameError={nameError}
          />
          {bot && (
            <div className="flex flex-col gap-3">
              {machineOffline ? (
                <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                  <WifiOff aria-hidden="true" className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1">{t("people.bots.machineOfflineReconnectItToSwitch")}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11 shrink-0 sm:min-h-7"
                    onClick={() => handleOpenMachines(selectedMachine?.id)}
                  >
                    {t("people.bots.reconnectMachine")}
                  </Button>
                </div>
              ) : null}
              <BotRuntimeFields
                machineId={selectedMachine?.id}
                options={runtimeOptions}
                runtime={runtime}
                model={model}
                daemonVersion={selectedMachine?.daemonVersion}
                reasoningEffort={reasoningEffort}
                onRuntimeChange={setRuntime}
                onModelChange={setModel}
                onReasoningEffortChange={setReasoningEffort}
                onOpenMachines={() => handleOpenMachines()}
              />
              <BotRemoteMachinesField
                checked={allowRemoteMachines}
                onCheckedChange={setAllowRemoteMachines}
                disabled={isSubmitting}
              />
              <BotAllowedDevicesField
                machines={machines}
                selectedIds={allowedMachineIds}
                onChange={setAllowedMachineIds}
                disabled={isSubmitting}
              />
            </div>
          )}
      </CommunitySheet>
      <AlertDialog open={confirmProviderSwitch} onOpenChange={setConfirmProviderSwitch}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("people.bots.switchAiAgentAndStartA")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("people.bots.switchAgentDesc", { from: runtimeLabel(bot?.runtime ?? ""), to: runtimeLabel(runtime) })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("pins.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirmProviderSwitch(false)
                void performSubmit()
              }}
            >
              {t("people.bots.switchAiAgent")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
