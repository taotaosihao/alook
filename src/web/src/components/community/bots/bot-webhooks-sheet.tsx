"use client"

import { useMemo } from "react"
import { useAtom, useCreateAtom } from "@tanstack/react-store"
import {
  BOT_WEBHOOK_MAX_PER_BOT,
  BOT_WEBHOOK_NAME_MAX_LENGTH,
  BOT_WEBHOOK_PROVIDER_META,
  BOT_WEBHOOK_SECRET_MAX_LENGTH,
  BotWebhookCreateSchema,
  BotWebhookUpdateSchema,
  defaultBotImAccessPolicy,
  isFeishuFamilyProvider,
  type BotImAccessPolicy,
  type BotTriggerCategory,
  type BotWebhookCreateInput,
  type BotWebhookProvider,
  type BotWebhookSummary,
  type BotWebhookUpdateInput,
} from "@alook/shared"
import {
  ChevronLeft,
  CircleCheck,
  Play,
} from "@/components/icons/lucide"
import { toast } from "sonner"
import { AgentAvatar } from "@/components/avatar"
import { Button } from "@/components/ui/button"
import { IconButton } from "@/components/ui/icon-button"
import { ConfirmDialog, UnsavedChangesDialog } from "@/components/ui/confirm-dialog"
import { FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import {
  useBotWebhookDeliveries,
  useBotWebhooks,
} from "@/hooks/community/use-bot-webhooks"
import { useSyncUnsavedDirty, useUnsavedCloseGuard } from "@/hooks/use-unsaved-close-guard"
import { getErrorMessage } from "@/lib/api/client"
import { tid } from "@/lib/community/testids"
import { isAbortError } from "@/lib/errors"
import { cn } from "@/lib/utils"
import { ConversationResolutionErrorFrame } from "../channels/conversation-resolution-error-frame"
import { CommunitySheet } from "../shell/community-sheet"
import {
  CopyableWellField,
  DisclosureToggle,
  ExternalSecretSaveForm,
  ImPairingCodeWell,
  ImProviderCredentialFields,
  MonoInputField,
  SetupStepsList,
  TRIGGER_CONTROL_CLASS,
  triggerUrlLabel,
  WeChatQrStage,
} from "./bot-trigger-shared"
import { BotTriggerProviderChooser } from "./bot-trigger-provider-chooser"
import {
  BotTriggerHistoryList,
  BotTriggersListPanel,
  effectiveWebhookProvider,
  formatDeliveryError,
} from "./bot-triggers-list-panel"
import {
  BotWebhookFilterBadges,
  BotWebhookFilterFields,
  createWebhookFilterDraft,
  isCoalesceDraftDirty,
  isPayloadFilterDraftDirty,
  isWebhookFilterDraftDirty,
  parseEventFilterInput,
  serializeWebhookFilterDraft,
} from "./bot-webhook-filter-fields"
import { WebhookProviderIcon } from "./webhook-provider-icon"
import { useT } from "@/lib/i18n"
import { localizedProviderMeta, rotateLinkDescriptionKey } from "./webhook-provider-copy"

const control = TRIGGER_CONTROL_CLASS

type SheetView =
  | { kind: "list" }
  | { kind: "choose"; category: BotTriggerCategory }
  | { kind: "create"; provider: BotWebhookProvider }
  | { kind: "edit"; webhook: BotWebhookSummary }
  | { kind: "pair"; webhookId: string; fallbackWebhook: BotWebhookSummary }
  | { kind: "qr"; webhookId: string; fallbackWebhook: BotWebhookSummary }

type RevealedCredentials = {
  heading: string
  webhook: BotWebhookSummary
  webhookUrl?: string
  signingSecret: string | null
}

type DoneDialogState = {
  open: boolean
  title: string
  description: string
  confirmLabel: string
}

type ConfirmWebhookDialogState = {
  open: boolean
  webhook: BotWebhookSummary | null
}

function parseAllowedSendersInput(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[\n,]+/)
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    ),
  ]
}

function ImPairingSection({
  botName,
  webhook,
  refreshing,
  onRefreshCode,
}: {
  botName: string
  webhook: BotWebhookSummary
  refreshing: boolean
  onRefreshCode: (webhookId: string) => Promise<void>
}) {
  const t = useT()
  const [refreshError, setRefreshError] = useAtom(useCreateAtom<string | null>(null))
  const meta = localizedProviderMeta(effectiveWebhookProvider(webhook))
  const isPaired = webhook.accessPolicy === "anyone" || webhook.allowedSenders.length > 0
  const code = webhook.pairingCode
  const isExpired = !code && Boolean(webhook.pairingExpiresAt)

  const triggerRefresh = async () => {
    setRefreshError(null)
    try {
      await onRefreshCode(webhook.id)
    } catch (cause) {
      if (!isAbortError(cause)) {
        setRefreshError(getErrorMessage(cause, t("people.bots.couldNotGenerateANewPairing")))
      }
    }
  }

  if (isPaired) {
    return (
      <div
        data-testid={tid.botImPairingPanel}
        className="flex items-start gap-2.5 rounded-xl border border-border/70 bg-muted/40 p-3.5"
      >
        <CircleCheck className="mt-0.5 size-4 shrink-0 text-status-online" aria-hidden />
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="text-sm font-medium text-foreground">{t("people.bots.accountVerified")}</p>
          <p className="text-xs leading-5 text-muted-foreground">
            {t("people.bots.youCanChatWithBotIn", { bot: botName, provider: meta.label })}
          </p>
        </div>
      </div>
    )
  }

  return (
    <div data-testid={tid.botImPairingPanel} className="space-y-3">
      <Separator />
      <ImPairingCodeWell
        sourceKey={`im-pair:${webhook.id}`}
        provider={webhook.provider}
        code={code}
        isExpired={isExpired}
        botUsername={webhook.botUsername}
        refreshing={refreshing}
        refreshError={refreshError}
        onRefresh={() => {
          void triggerRefresh()
        }}
        codeTestId={tid.botImPairingCode}
        refreshTestId={tid.botImPairingRefresh}
      />
    </div>
  )
}

function ImPairingPanel({
  botName,
  webhook,
  refreshing,
  onRefreshCode,
  onDone,
}: {
  botName: string
  webhook: BotWebhookSummary
  refreshing: boolean
  onRefreshCode: (webhookId: string) => Promise<void>
  onDone: () => void
}) {
  const t = useT()
  const meta = localizedProviderMeta(effectiveWebhookProvider(webhook))
  const isPaired = webhook.accessPolicy === "anyone" || webhook.allowedSenders.length > 0

  return (
    <section className="space-y-6">
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <WebhookProviderIcon provider={webhook.provider} className="size-5 shrink-0" />
          <h3 className="text-base font-medium">
            {isPaired ? t("people.bots.nameIsReady", { name: webhook.name }) : t("people.bots.verifyName", { name: webhook.name })}
          </h3>
        </div>
        <p className="text-sm leading-6 text-muted-foreground">
          {isPaired
            ? t("people.bots.yourProviderAccountIsLinkedTo", { provider: meta.label, bot: botName })
            : t("people.bots.completeThisQuickCheckSoOnly", { bot: botName })}
        </p>
      </div>

      <ImPairingSection
        botName={botName}
        webhook={webhook}
        refreshing={refreshing}
        onRefreshCode={onRefreshCode}
      />

      <div className="flex justify-end gap-2">
        <Button type="button" variant={isPaired ? "default" : "ghost"} className={control} onClick={onDone}>
          {isPaired ? t("people.common.done") : t("people.bots.skipForNow")}
        </Button>
      </div>
    </section>
  )
}

function CredentialsReveal({
  botName,
  revealed,
  liveWebhook,
  testing,
  savingSecret,
  refreshingPairing,
  onDirtyChange,
  onSaveExternalSecret,
  onRefreshPairingCode,
  onSendTest,
  onRequestDone,
}: {
  botName: string
  revealed: RevealedCredentials
  liveWebhook: BotWebhookSummary
  testing: boolean
  savingSecret: boolean
  refreshingPairing: boolean
  onDirtyChange?: (dirty: boolean) => void
  onSaveExternalSecret: (webhookId: string, secret: string) => Promise<void>
  onRefreshPairingCode: (webhookId: string) => Promise<void>
  onSendTest: (webhook: BotWebhookSummary) => Promise<void>
  onRequestDone: (needsConfirm: boolean) => void
}) {
  const t = useT()
  const [externalSecret, setExternalSecret] = useAtom(useCreateAtom(""))
  const meta = localizedProviderMeta(effectiveWebhookProvider(liveWebhook))
  const isIm = liveWebhook.category === "im"
  const showImPairing =
    isIm &&
    liveWebhook.transport === "cloud_webhook" &&
    (liveWebhook.pairingCode !== null ||
      (liveWebhook.accessPolicy === "allowlist" && liveWebhook.allowedSenders.length === 0) ||
      (revealed.webhook.pairingCode !== null && liveWebhook.allowedSenders.length > 0))
  const needsExternalSecret = !isIm && meta.secretMode === "external"
  useSyncUnsavedDirty(
    needsExternalSecret &&
      !revealed.webhook.hasSigningSecret &&
      externalSecret.trim().length > 0 &&
      !savingSecret,
    onDirtyChange,
  )
  const hasOneTimeSecret = Boolean(revealed.webhookUrl || revealed.signingSecret)
  const urlLabel = triggerUrlLabel(liveWebhook.provider)

  return (
    <section className="space-y-6" data-testid={tid.botWebhookCredentialsPanel}>
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <WebhookProviderIcon provider={revealed.webhook.provider} className="size-5 shrink-0" />
          <h3 className="text-base font-medium">{revealed.heading}</h3>
        </div>
        {hasOneTimeSecret ? (
          <p className="text-sm leading-6 text-muted-foreground">
            {revealed.webhookUrl && revealed.signingSecret
              ? t("people.bots.copyThisLinkAndKeyNow")
              : revealed.webhookUrl
                ? t("people.bots.copyThisLinkNowYouCannot")
                : t("people.bots.copyThisVerificationKeyNowYou")}
          </p>
        ) : null}
      </div>

      <div className="space-y-4">
        {revealed.webhookUrl ? (
          <CopyableWellField
            id="bot-webhook-url"
            label={urlLabel}
            value={revealed.webhookUrl}
            testId={tid.botWebhookUrlValue}
          />
        ) : null}
        {revealed.signingSecret ? (
          <CopyableWellField
            id="bot-webhook-secret"
            label={t("people.common.verificationKey")}
            value={revealed.signingSecret}
            testId={tid.botWebhookSecretValue}
          />
        ) : null}
      </div>

      {needsExternalSecret ? (
        <div className="space-y-2">
          <ExternalSecretSaveForm
            id="bot-webhook-external-secret"
            provider={liveWebhook.provider}
            saved={revealed.webhook.hasSigningSecret}
            saving={savingSecret}
            value={externalSecret}
            onChange={setExternalSecret}
            onSave={(secret) => onSaveExternalSecret(revealed.webhook.id, secret)}
            inputTestId={tid.botWebhookExternalSecretInput}
            saveTestId={tid.botWebhookExternalSecretSave}
          />
        </div>
      ) : null}

      <SetupStepsList label={meta.label} steps={meta.setupSteps} />

      {showImPairing ? (
        <ImPairingSection
          botName={botName}
          webhook={liveWebhook}
          refreshing={refreshingPairing}
          onRefreshCode={onRefreshPairingCode}
        />
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {!isIm ? (
          <Button
            type="button"
            variant="ghost"
            className={`${control} gap-1.5`}
            disabled={testing}
            onClick={() => { void onSendTest(revealed.webhook) }}
          >
            <Play className="size-3.5" aria-hidden />
            {testing ? t("people.bots.sendingTest") : t("people.bots.sendTest")}
          </Button>
        ) : null}
        <Button
          type="button"
          className={control}
          onClick={() => onRequestDone(hasOneTimeSecret)}
        >
          {t("people.common.done")}
        </Button>
      </div>
    </section>
  )
}

function WeChatQrPanel({
  botId,
  webhook,
  starting,
  onStartQr,
  onBack,
}: {
  botId: string
  webhook: BotWebhookSummary
  starting: boolean
  onStartQr: (triggerId: string) => Promise<void>
  onBack: () => void
}) {
  const t = useT()
  const [startError, setStartError] = useAtom(useCreateAtom<string | null>(null))
  const machineLabel = webhook.machineName ?? t("people.bots.yourMachine")

  const triggerGenerate = async () => {
    setStartError(null)
    try {
      await onStartQr(webhook.id)
    } catch (cause) {
      if (!isAbortError(cause)) {
        setStartError(getErrorMessage(cause, t("people.bots.couldNotGenerateAWechatQr")))
      }
    }
  }

  return (
    <section className="space-y-6" data-testid={tid.botImQrPanel}>
      <div className="space-y-2">
        <div className="flex items-center gap-1.5">
          <IconButton
            type="button"
            variant="ghost"
            size="icon-sm"
            tooltip={t("people.bots.backToTriggers")}
            className="-ml-1.5 size-11 text-muted-foreground hover:text-foreground sm:size-7"
            onClick={onBack}
          >
            <ChevronLeft className="size-4" aria-hidden />
          </IconButton>
          <WebhookProviderIcon provider="wechat" className="size-5 shrink-0" />
          <h3 className="text-base font-medium">{webhook.name}</h3>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          {t("people.bots.runsOnMachineWhileOnlineSupports", { machine: machineLabel })}
        </p>
      </div>

      <WeChatQrStage
        botId={botId}
        triggerId={webhook.id}
        machineName={webhook.machineName}
        machineOnline={webhook.machineOnline}
        starting={starting}
        startError={startError}
        initialConnected={webhook.connectionStatus === "connected"}
        initialAccountLabel={webhook.botAccountLabel}
        initialDaemonError={webhook.connectionStatus === "error" ? webhook.daemonLastError : null}
        onGenerate={() => {
          void triggerGenerate()
        }}
        svgTestId={tid.botImQrSvg}
        statusTestId={tid.botImQrStatus}
        generateTestId={tid.botImQrGenerate}
        backAction={
          <Button type="button" variant="ghost" className={control} onClick={onBack}>
            {t("schedule.back")}
          </Button>
        }
        laterAction={
          <Button type="button" variant="ghost" className={control} onClick={onBack}>
            {t("people.bots.later")}
          </Button>
        }
        doneAction={
          <Button type="button" className={control} onClick={onBack}>
            {t("people.common.done")}
          </Button>
        }
      />
    </section>
  )
}

function TriggerForm({
  botName,
  provider,
  webhook,
  pending,
  onDirtyChange,
  onChangeProvider,
  onCancel,
  onSubmitCreate,
  onSubmitUpdate,
}: {
  botName: string
  provider: BotWebhookProvider
  webhook?: BotWebhookSummary
  pending: boolean
  onDirtyChange?: (dirty: boolean) => void
  onChangeProvider?: () => void
  onCancel: () => void
  onSubmitCreate: (input: BotWebhookCreateInput) => Promise<void>
  onSubmitUpdate: (webhookId: string, input: BotWebhookUpdateInput) => Promise<void>
}) {
  const t = useT()
  const effectiveProvider = webhook ? effectiveWebhookProvider(webhook) : provider
  const meta = localizedProviderMeta(effectiveProvider)
  const isIm = meta.category === "im"
  const isFeishuFamily = isFeishuFamilyProvider(effectiveProvider)
  const defaultName = webhook
    ? webhook.name
    : provider === "generic"
      ? ""
      : BOT_WEBHOOK_PROVIDER_META[effectiveProvider].label
  const initialRequireSecret = webhook?.hasSigningSecret ?? false
  const initialFeishuAppId = webhook?.feishuAppId ?? ""
  const initialAccessPolicy: BotImAccessPolicy = webhook?.accessPolicy ?? defaultBotImAccessPolicy(provider)
  const initialAllowedSendersText = (webhook?.allowedSenders ?? []).join("\n")
  const initialRequireMentionInGroups = webhook?.requireMentionInGroups ?? true
  const initialEventFilterText = (webhook?.eventFilter ?? []).join(", ")
  const initialFilterDraft = useMemo(() => createWebhookFilterDraft(webhook), [webhook])
  const hasInitialFilterConfig =
    initialEventFilterText.length > 0 ||
    initialFilterDraft.payloadRules.length > 0 ||
    initialFilterDraft.coalesceWindowSec.length > 0

  const [name, setName] = useAtom(useCreateAtom(defaultName))
  const [requireSecret, setRequireSecret] = useAtom(useCreateAtom(initialRequireSecret))
  const [externalSecret, setExternalSecret] = useAtom(useCreateAtom(""))
  const [botToken, setBotToken] = useAtom(useCreateAtom(""))
  const [feishuAppId, setFeishuAppId] = useAtom(useCreateAtom(initialFeishuAppId))
  const [feishuAppSecret, setFeishuAppSecret] = useAtom(useCreateAtom(""))
  const [feishuVerificationToken, setFeishuVerificationToken] = useAtom(useCreateAtom(""))
  const [feishuEncryptKey, setFeishuEncryptKey] = useAtom(useCreateAtom(""))
  const [accessPolicy, setAccessPolicy] = useAtom(
    useCreateAtom<BotImAccessPolicy>(initialAccessPolicy),
  )
  const [allowedSendersText, setAllowedSendersText] = useAtom(
    useCreateAtom(initialAllowedSendersText),
  )
  const [eventFilterText, setEventFilterText] = useAtom(
    useCreateAtom(initialEventFilterText),
  )
  const [filterDraft, setFilterDraft] = useAtom(
    useCreateAtom(initialFilterDraft),
  )
  const [allowedSendersOpen, setAllowedSendersOpen] = useAtom(
    useCreateAtom(Boolean(initialAllowedSendersText.trim())),
  )
  const [eventFilterOpen, setEventFilterOpen] = useAtom(
    useCreateAtom(!isIm && hasInitialFilterConfig),
  )
  const [requireMentionInGroups, setRequireMentionInGroups] = useAtom(
    useCreateAtom(initialRequireMentionInGroups),
  )
  const [error, setError] = useAtom(useCreateAtom<string | null>(null))
  const [pendingLeaveAction, setPendingLeaveAction] = useAtom(
    useCreateAtom<"cancel" | "change-provider" | null>(null),
  )

  const dirty =
    name !== defaultName ||
    requireSecret !== initialRequireSecret ||
    externalSecret.length > 0 ||
    botToken.length > 0 ||
    feishuAppId !== initialFeishuAppId ||
    feishuAppSecret.length > 0 ||
    feishuVerificationToken.length > 0 ||
    feishuEncryptKey.length > 0 ||
    accessPolicy !== initialAccessPolicy ||
    allowedSendersText !== initialAllowedSendersText ||
    (!isIm && eventFilterText !== initialEventFilterText) ||
    (!isIm && isWebhookFilterDraftDirty(filterDraft, initialFilterDraft)) ||
    requireMentionInGroups !== initialRequireMentionInGroups

  useSyncUnsavedDirty(dirty && !pending, onDirtyChange)

  const leaveGuard = useUnsavedCloseGuard({
    dirty,
    disabled: pending,
    onClose: () => {
      const action = pendingLeaveAction
      setPendingLeaveAction(null)
      if (action === "change-provider" && onChangeProvider) onChangeProvider()
      else onCancel()
    },
  })

  const requestCancel = () => {
    if (!dirty || pending) {
      onCancel()
      return
    }
    setPendingLeaveAction("cancel")
    leaveGuard.requestClose()
  }

  const requestChangeProvider = () => {
    if (!onChangeProvider) return
    if (!dirty || pending) {
      onChangeProvider()
      return
    }
    setPendingLeaveAction("change-provider")
    leaveGuard.requestClose()
  }

  return (
    <>
      <form
        className="space-y-6"
        onSubmit={async (event) => {
          event.preventDefault()
          if (pending || (Boolean(webhook) && !dirty)) return
        setError(null)

        const trimmedSecret = externalSecret.trim()
        const trimmedBotToken = botToken.trim()
        const trimmedAppId = feishuAppId.trim()
        const trimmedAppSecret = feishuAppSecret.trim()
        const trimmedVerifyToken = feishuVerificationToken.trim()
        const trimmedEncryptKey = feishuEncryptKey.trim()
        const allowedSenders = isIm ? parseAllowedSendersInput(allowedSendersText) : undefined
        const eventFilter = !isIm ? parseEventFilterInput(eventFilterText) : null
        const payloadFilterDirty = !isIm && isPayloadFilterDraftDirty(filterDraft, initialFilterDraft)
        const coalesceDirty = !isIm && isCoalesceDraftDirty(filterDraft, initialFilterDraft)
        const serializedFilters = !isIm
          ? serializeWebhookFilterDraft(filterDraft, { validatePayload: !webhook || payloadFilterDirty, validateCoalesce: !webhook || coalesceDirty })
          : ({ ok: true as const, payloadFilter: null, coalesce: null })
        if (!serializedFilters.ok) {
          setError(serializedFilters.error)
          return
        }

        if (!webhook && isIm) {
          if (provider === "telegram" && !trimmedBotToken) {
            setError(t("people.bots.botTokenIsRequired"))
            return
          }
          if (isFeishuFamily && (!trimmedAppId || !trimmedAppSecret)) {
            setError(t("people.bots.appIdAndAppSecretAre"))
            return
          }
          if (provider === "slack") {
            if (!trimmedSecret) {
              setError(t("people.bots.slackSigningSecretIsRequired"))
              return
            }
            if (!trimmedBotToken) {
              setError(t("people.bots.slackBotUserOauthTokenXoxb"))
              return
            }
          }
        }

        const commonFields = {
          name,
          ...(meta.secretMode === "optional" ? { requireSecret } : {}),
          ...(isFeishuFamily
            ? {
                ...(trimmedVerifyToken.length > 0 ? { feishuVerificationToken: trimmedVerifyToken } : {}),
                ...(trimmedEncryptKey.length > 0 ? { feishuEncryptKey: trimmedEncryptKey } : {}),
              }
            : {}),
          ...(isIm
            ? {
                accessPolicy,
                allowedSenders,
                ...(meta.supportsGroups ? { requireMentionInGroups } : {}),
              }
            : {}),
        }

        if (webhook) {
          const updatePayload: BotWebhookUpdateInput = {
            ...commonFields,
            ...(!isIm && eventFilterText !== initialEventFilterText ? { eventFilter } : {}),
            ...(payloadFilterDirty ? { payloadFilter: serializedFilters.payloadFilter } : {}),
            ...(coalesceDirty ? { coalesce: serializedFilters.coalesce } : {}),
            ...((meta.secretMode === "external" || provider === "slack") && trimmedSecret.length > 0
              ? { signingSecret: trimmedSecret }
              : {}),
            ...((provider === "telegram" || provider === "slack") && trimmedBotToken.length > 0
              ? { botToken: trimmedBotToken }
              : {}),
            ...(isFeishuFamily
              ? {
                  ...(trimmedAppId.length > 0 ? { feishuAppId: trimmedAppId } : {}),
                  ...(trimmedAppSecret.length > 0 ? { feishuAppSecret: trimmedAppSecret } : {}),
                }
              : {}),
          }
          const parsed = BotWebhookUpdateSchema.safeParse(updatePayload)
          if (!parsed.success) {
            setError(parsed.error.issues[0]?.message ?? t("people.bots.checkTheFieldsAndTryAgain"))
            return
          }
          try {
            await onSubmitUpdate(webhook.id, parsed.data)
          } catch (cause) {
            if (!isAbortError(cause)) {
              setError(getErrorMessage(cause, t("people.bots.couldNotUpdateThisTriggerTry")))
            }
          }
          return
        }

        const createPayload = {
          ...commonFields,
          provider,
          instruction: "",
          eventFilter,
          ...(!isIm && serializedFilters.payloadFilter
            ? { payloadFilter: serializedFilters.payloadFilter }
            : {}),
          ...(!isIm && serializedFilters.coalesce
            ? { coalesce: serializedFilters.coalesce }
            : {}),
          ...(provider === "slack" ? { signingSecret: trimmedSecret, botToken: trimmedBotToken } : {}),
          ...(provider === "telegram" ? { botToken: trimmedBotToken } : {}),
          ...(isFeishuFamily ? { feishuAppId: trimmedAppId, feishuAppSecret: trimmedAppSecret } : {}),
        }
        const parsed = BotWebhookCreateSchema.safeParse(createPayload)
        if (!parsed.success) {
          setError(parsed.error.issues[0]?.message ?? t("people.bots.checkTheFieldsAndTryAgain"))
          return
        }
        try {
          await onSubmitCreate(parsed.data)
        } catch (cause) {
          if (!isAbortError(cause)) {
            setError(getErrorMessage(cause, t("people.bots.couldNotCreateThisTriggerTry")))
          }
        }
      }}
    >
      <div className="space-y-2">
        <div className="flex items-center gap-1.5">
          {!webhook && onChangeProvider ? (
            <IconButton
              type="button"
              variant="ghost"
              size="icon-sm"
              data-testid={tid.botWebhookChangeProvider}
              tooltip={t("people.bots.chooseAnotherSource")}
              className="-ml-1.5 size-11 text-muted-foreground hover:text-foreground sm:size-7"
              onClick={requestChangeProvider}
              disabled={pending}
            >
              <ChevronLeft className="size-4" aria-hidden />
            </IconButton>
          ) : null}
          <WebhookProviderIcon provider={provider} className="size-5 shrink-0" />
          <h3 className="text-base font-medium">
            {webhook
              ? t("people.bots.editName", { name: meta.label })
              : isIm
                ? t("people.bots.connectName", { name: meta.label })
                : t("people.bots.newNameTrigger", { name: meta.label })}
          </h3>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          {provider === "wechat"
            ? t("people.bots.runsOnYourBotsMachineWhile")
            : meta.shortDescription}
        </p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="bot-webhook-name">{t("pins.name")}</Label>
        <Input
          id="bot-webhook-name"
          data-testid={tid.botWebhookNameInput}
          className={control}
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={BOT_WEBHOOK_NAME_MAX_LENGTH}
          placeholder={meta.defaultNamePlaceholder}
          autoComplete="off"
          required
          disabled={pending}
        />
      </div>

      {provider === "telegram" || isFeishuFamilyProvider(provider) || provider === "slack" ? (
        <div className={provider === "telegram" ? "space-y-3" : "space-y-4"}>
          <ImProviderCredentialFields
            provider={provider}
            mode="sheet"
            isEdit={Boolean(webhook)}
            disabled={pending}
            idPrefix="bot-im"
            hasOutboundCredentials={webhook?.hasOutboundCredentials}
            hasSigningSecret={webhook?.hasSigningSecret}
            testIds={{
              botToken: tid.botImBotTokenInput,
              signingSecret: tid.botWebhookExternalSecretInput,
              feishuAppId: tid.botImFeishuAppIdInput,
              feishuAppSecret: tid.botImFeishuAppSecretInput,
              feishuVerificationToken: tid.botImFeishuVerificationTokenInput,
              feishuEncryptKey: tid.botImFeishuEncryptKeyInput,
            }}
            values={{ botToken, signingSecret: externalSecret, feishuAppId, feishuAppSecret, feishuVerificationToken, feishuEncryptKey }}
            onChange={(field, value) => ({
              botToken: setBotToken,
              signingSecret: setExternalSecret,
              feishuAppId: setFeishuAppId,
              feishuAppSecret: setFeishuAppSecret,
              feishuVerificationToken: setFeishuVerificationToken,
              feishuEncryptKey: setFeishuEncryptKey,
            }[field](value))}
          />
        </div>
      ) : provider === "wechat" ? null : meta.secretMode === "optional" ? (
        <div className="space-y-2">
          <Label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 sm:min-h-8">
            <span>{t("people.bots.protectWithAKey")}</span>
            <Switch
              data-testid={tid.botWebhookRequireSecret}
              checked={requireSecret}
              onCheckedChange={setRequireSecret}
              disabled={pending}
            />
          </Label>
          <p className="text-xs leading-5 text-muted-foreground">
            {requireSecret
              ? t("people.bots.otherAppsMustIncludeTheVerification")
              : webhook
                ? t("people.bots.anyoneWithThePrivateTriggerLink")
                : t("people.bots.nextAlookCreatesAPrivateLink")}
          </p>
        </div>
      ) : meta.secretMode === "external" && webhook ? (
        <div className="space-y-4">
          <MonoInputField
            id="bot-webhook-edit-secret"
            label={webhook.hasSigningSecret ? t("people.bots.replaceVerificationKeyOptional") : t("people.common.verificationKey")}
            testId={tid.botWebhookExternalSecretInput}
            value={externalSecret}
            onChange={setExternalSecret}
            maxLength={BOT_WEBHOOK_SECRET_MAX_LENGTH}
            placeholder={
              webhook.hasSigningSecret ? t("people.bots.leaveBlankToKeepCurrentKey") : meta.secretPlaceholder
            }
            disabled={pending}
          />
          <SetupStepsList label={meta.label} steps={meta.setupSteps} />
        </div>
      ) : !webhook ? (
        <p className="text-xs leading-5 text-muted-foreground">
          {meta.secretMode === "generated"
            ? t("people.bots.nextAlookCreatesAPrivateLink2", { provider: meta.label })
            : t("people.bots.nextExternalKey", { provider: meta.label })}
        </p>
      ) : null}

      {!isIm ? (
        <div className="flex flex-col gap-1.5">
          <DisclosureToggle
            open={eventFilterOpen}
            onToggle={() => setEventFilterOpen((open) => !open)}
            label={t("people.bots.filtersDuplicateLimitsOptional")}
            testId={tid.botWebhookEventFilterToggle}
          />
          {eventFilterOpen ? (
            <BotWebhookFilterFields
              provider={provider}
              eventFilterText={eventFilterText}
              onEventFilterChange={setEventFilterText}
              draft={filterDraft}
              onChange={setFilterDraft}
              disabled={pending}
            />
          ) : null}
        </div>
      ) : null}

      {isIm ? (
        <div className="space-y-4">
          <Separator />
          <div className="space-y-2">
            <Label>{t("people.bots.whoCanReachName", { name: botName })}</Label>
            <RadioGroup
              value={accessPolicy}
              name="im-access-policy"
              aria-label={t("people.bots.whoCanReachName", { name: botName })}
              onValueChange={(value) => setAccessPolicy(value as BotImAccessPolicy)}
              className="flex flex-col gap-2"
            >
              {(
                [
                  {
                    value: "allowlist",
                    label: t("people.bots.allowedSendersOnly"),
                    description: t("people.bots.verifyYourselfWithA6Digit"),
                  },
                  {
                    value: "anyone",
                    label: t("people.bots.anyone"),
                    description:
                      provider === "wechat"
                        ? t("people.bots.messagesFromTheWechatAccountThat")
                        : t("people.bots.anyoneWhoFindsThisBotCan"),
                  },
                ] as const
              ).map((option) => {
                const selected = accessPolicy === option.value
                return (
                  <FieldLabel
                    key={option.value}
                    data-selected={selected || undefined}
                    data-testid={tid.botImAccessPolicy(option.value)}
                    className={cn(
                      "flex w-full cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 transition-colors",
                      selected
                        ? "border-primary bg-primary/5"
                        : "border-border/50 hover:border-foreground/20",
                      pending && "pointer-events-none opacity-40",
                    )}
                  >
                    <RadioGroupItem value={option.value} disabled={pending} className="mt-0.5 size-3.5" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium text-foreground">{option.label}</span>
                      <span
                        className={cn(
                          "block text-xs leading-5",
                          option.value === "anyone" && provider !== "wechat" && selected
                            ? "text-warning"
                            : "text-muted-foreground",
                        )}
                      >
                        {option.description}
                      </span>
                    </span>
                  </FieldLabel>
                )
              })}
            </RadioGroup>
            {accessPolicy === "allowlist" ? (
              <div className="flex flex-col gap-1.5 pt-1">
                <DisclosureToggle
                  open={allowedSendersOpen}
                  onToggle={() => setAllowedSendersOpen((open) => !open)}
                  label={t("people.bots.preApproveSenderIdsOptional")}
                />
                {allowedSendersOpen ? (
                  <div className="space-y-1.5 pt-1">
                    <Label htmlFor="bot-im-allowed-senders" className="text-xs text-muted-foreground">
                      {t("people.bots.allowedSenderIds")}
                    </Label>
                    <Textarea
                      id="bot-im-allowed-senders"
                      data-testid={tid.botImAllowedSendersInput}
                      rows={2}
                      value={allowedSendersText}
                      onChange={(event) => setAllowedSendersText(event.target.value)}
                      placeholder={t("people.bots.oneSenderIdPerLineOr")}
                      disabled={pending}
                      className="font-mono text-xs"
                    />
                    <p className="text-xs leading-5 text-muted-foreground">
                      {t("people.bots.leaveEmptyToVerifyYourselfWith")}
                    </p>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {meta.supportsGroups ? (
            <Label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 sm:min-h-8">
              <span>{t("people.bots.onlyRespondWhenMentionedInGroups")}</span>
              <Switch
                data-testid={tid.botImRequireMention}
                checked={requireMentionInGroups}
                onCheckedChange={setRequireMentionInGroups}
                disabled={pending}
              />
            </Label>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" className={control} onClick={requestCancel} disabled={pending}>
          {t("pins.cancel")}
        </Button>
        <Button
          type="submit"
          className={control}
          data-testid={tid.botWebhookSubmit}
          disabled={pending || (Boolean(webhook) && !dirty)}
        >
          {pending
            ? t("pins.saving")
            : webhook
              ? t("todos.saveChanges")
              : provider === "wechat"
                ? t("people.bots.continueToQr")
                : isIm
                  ? t("people.bots.connectName", { name: meta.label })
                  : t("people.bots.createTrigger")}
        </Button>
      </div>
      </form>
      {dirty || leaveGuard.confirmOpen ? (
        <UnsavedChangesDialog
          open={leaveGuard.confirmOpen}
          onKeepEditing={() => {
            setPendingLeaveAction(null)
            leaveGuard.cancelDiscard()
          }}
          onDiscard={leaveGuard.confirmDiscard}
        />
      ) : null}
    </>
  )
}

function TriggerHistoryPanel({
  botId,
  webhook,
  allowingSenderKey,
  onAllowSender,
}: {
  botId: string
  webhook: BotWebhookSummary
  allowingSenderKey: string | null
  onAllowSender: (webhook: BotWebhookSummary, senderId: string) => Promise<void>
}) {
  const deliveriesQuery = useBotWebhookDeliveries(botId, webhook.id, true)
  return (
    <BotTriggerHistoryList
      webhook={webhook}
      deliveries={deliveriesQuery.deliveries}
      isLoading={deliveriesQuery.isPending && !deliveriesQuery.data}
      isError={deliveriesQuery.isError}
      isRefreshing={deliveriesQuery.isFetching}
      allowingSenderKey={allowingSenderKey}
      onRefresh={() => { void deliveriesQuery.refetch() }}
      onAllowSender={onAllowSender}
    />
  )
}

export function BotWebhooksSheet({
  bot,
  open,
  onOpenChange,
}: {
  bot: { id: string; name: string; image?: string | null }
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <BotWebhooksSheetContent
      key={`${bot.id}:${open ? "open" : "closed"}`}
      bot={bot}
      open={open}
      onOpenChange={onOpenChange}
    />
  )
}

function BotWebhooksSheetContent({
  bot,
  open,
  onOpenChange,
}: {
  bot: { id: string; name: string; image?: string | null }
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = useT()
  const [selectedTab, setSelectedTab] = useAtom(useCreateAtom<BotTriggerCategory | null>(null))
  const [view, setView] = useAtom(useCreateAtom<SheetView>({ kind: "list" }))
  const [revealed, setRevealed] = useAtom(useCreateAtom<RevealedCredentials | null>(null))
  const [confirmDone, setConfirmDone] = useAtom(
    useCreateAtom<DoneDialogState>({
      open: false,
      title: t("people.bots.haveYouSavedThisLink"),
      description: t("people.bots.youCannotViewTheFullLink"),
      confirmLabel: t("people.bots.iveSavedIt"),
    }),
  )
  const [expandedDeliveriesId, setExpandedDeliveriesId] = useAtom(useCreateAtom<string | null>(null))
  const [confirmRotate, setConfirmRotate] = useAtom(
    useCreateAtom<ConfirmWebhookDialogState>({ open: false, webhook: null }),
  )
  const [confirmDelete, setConfirmDelete] = useAtom(
    useCreateAtom<ConfirmWebhookDialogState>({ open: false, webhook: null }),
  )
  const [actionError, setActionError] = useAtom(useCreateAtom<string | null>(null))
  const [formDirty, setFormDirty] = useAtom(useCreateAtom(false))

  const pollForPairing =
    view.kind === "pair" ||
    Boolean(
      revealed &&
        revealed.webhook.category === "im" &&
        revealed.webhook.transport === "cloud_webhook" &&
        revealed.webhook.accessPolicy === "allowlist",
    )
  const webhooksApi = useBotWebhooks(bot.id, open, { pollWhile: pollForPairing })

  const imTriggers = webhooksApi.webhooks.filter((item) => item.category === "im")
  const webhookTriggers = webhooksApi.webhooks.filter((item) => item.category === "webhook")
  const activeTab: BotTriggerCategory =
    selectedTab ??
    (imTriggers.length > 0 ? "im" : webhookTriggers.length > 0 ? "webhook" : "im")
  const atLimit = webhooksApi.webhooks.length >= BOT_WEBHOOK_MAX_PER_BOT

  const runWebhookAction = async (fallbackMsg: string, action: () => Promise<void>, onError?: () => void) => {
    setActionError(null)
    try {
      await action()
    } catch (cause) {
      if (!isAbortError(cause)) {
        onError?.()
        setActionError(getErrorMessage(cause, fallbackMsg))
      }
    }
  }

  const updateRevealedWebhook = (webhookId: string, webhook: BotWebhookSummary) => {
    setRevealed((current) =>
      current && current.webhook.id === webhookId ? { ...current, webhook } : current,
    )
  }

  const handleSendTest = (webhook: BotWebhookSummary) =>
    runWebhookAction(t("people.bots.couldNotSendATestNotification"), async () => {
      const { delivery } = await webhooksApi.testWebhook(webhook.id)
      if (delivery.status === "dispatched") {
        toast.success(t("people.bots.testSentToBot", { bot: bot.name }))
      } else if (delivery.status === "pending") {
        toast.success(t("people.bots.testQueuedBotsMachineIsOffline", { bot: bot.name }))
      } else {
        toast.error(formatDeliveryError(delivery.lastError) ?? t("people.bots.couldNotWakeThisBot"))
      }
      setExpandedDeliveriesId(webhook.id)
    })

  const handleAllowSender = (webhook: BotWebhookSummary, senderId: string) =>
    runWebhookAction(t("people.bots.couldNotAllowThisSenderTry"), async () => {
      await webhooksApi.allowSender(webhook.id, senderId)
      toast.success(t("people.bots.senderAllowed"))
    })

  const rotateDialogDescription = confirmRotate.webhook ? t(rotateLinkDescriptionKey(confirmRotate.webhook)) : ""

  const activeQrWebhook =
    view.kind === "qr"
      ? (webhooksApi.webhooks.find((item) => item.id === view.webhookId) ?? view.fallbackWebhook)
      : null
  const activePairWebhook =
    view.kind === "pair"
      ? (webhooksApi.webhooks.find((item) => item.id === view.webhookId) ?? view.fallbackWebhook)
      : null
  const liveRevealedWebhook = revealed
    ? (webhooksApi.webhooks.find((item) => item.id === revealed.webhook.id) ?? revealed.webhook)
    : null

  const handleRefreshPairingCode = async (webhookId: string) => {
    const updated = await webhooksApi.updateWebhook(webhookId, { regeneratePairingCode: true })
    updateRevealedWebhook(webhookId, updated.webhook)
  }

  const sheetDirty = formDirty && !webhooksApi.creating && !webhooksApi.updating

  return (
    <>
      <CommunitySheet
        open={open}
        dirty={sheetDirty}
        onOpenChange={(next) => {
          if (!next) {
            setFormDirty(false)
            setConfirmDone((current) => ({ ...current, open: false }))
            setConfirmRotate((current) => ({ ...current, open: false }))
            setConfirmDelete((current) => ({ ...current, open: false }))
          }
          onOpenChange(next)
        }}
        title={t("people.bots.triggers")}
        description={
          <span className="flex min-w-0 items-center gap-2">
            <AgentAvatar name={bot.name} avatarUrl={bot.image} seed={bot.id} size={24} />
            <span className="min-w-0 truncate" title={bot.name}>
              {bot.name}
            </span>
          </span>
        }
        contentTestId={tid.botWebhooksSheet}
        bodyClassName="flex flex-col gap-6"
      >
        {revealed && liveRevealedWebhook ? (
          <CredentialsReveal
            key={`${revealed.webhook.id}:${revealed.heading}`}
            botName={bot.name}
            revealed={revealed}
            liveWebhook={liveRevealedWebhook}
            testing={webhooksApi.testingWebhookId === revealed.webhook.id}
            savingSecret={webhooksApi.updating}
            refreshingPairing={webhooksApi.updating}
            onDirtyChange={setFormDirty}
            onSaveExternalSecret={async (webhookId, signingSecret) => {
              const updated = await webhooksApi.updateWebhook(webhookId, { signingSecret })
              updateRevealedWebhook(webhookId, updated.webhook)
              toast.success(t("people.bots.verificationKeySaved"))
            }}
            onRefreshPairingCode={handleRefreshPairingCode}
            onSendTest={handleSendTest}
            onRequestDone={(needsConfirm) => {
              if (!needsConfirm) {
                setRevealed(null)
                return
              }
              const both = Boolean(revealed.webhookUrl && revealed.signingSecret)
              const onlyUrl = Boolean(revealed.webhookUrl && !revealed.signingSecret)
              setConfirmDone({
                open: true,
                title: both
                  ? t("people.bots.haveYouSavedThisLinkAnd")
                  : onlyUrl
                    ? t("people.bots.haveYouSavedThisLink")
                    : t("people.bots.haveYouSavedThisKey"),
                description: both
                  ? t("people.bots.youCannotViewTheFullLink2")
                  : onlyUrl
                    ? t("people.bots.youCannotViewTheFullLink")
                    : t("people.bots.youCannotViewThisVerificationKey"),
                confirmLabel: both ? t("people.bots.iveSavedThem") : t("people.bots.iveSavedIt"),
              })
            }}
          />
        ) : view.kind === "pair" && activePairWebhook ? (
          <ImPairingPanel
            key={`pair:${activePairWebhook.id}`}
            botName={bot.name}
            webhook={activePairWebhook}
            refreshing={webhooksApi.updating}
            onRefreshCode={handleRefreshPairingCode}
            onDone={() => setView({ kind: "list" })}
          />
        ) : view.kind === "qr" && activeQrWebhook ? (
          <WeChatQrPanel
            key={`qr:${activeQrWebhook.id}`}
            botId={bot.id}
            webhook={activeQrWebhook}
            starting={webhooksApi.startingQrTriggerId === activeQrWebhook.id}
            onStartQr={async (triggerId) => {
              await webhooksApi.startImQr(triggerId)
            }}
            onBack={() => setView({ kind: "list" })}
          />
        ) : view.kind === "choose" ? (
          <BotTriggerProviderChooser
            category={view.category}
            canGoBack
            onSelect={(provider) => setView({ kind: "create", provider })}
            onCancel={() => setView({ kind: "list" })}
          />
        ) : view.kind === "create" ? (
          <TriggerForm
            key={`create:${view.provider}`}
            botName={bot.name}
            provider={view.provider}
            pending={webhooksApi.creating}
            onDirtyChange={setFormDirty}
            onChangeProvider={() => {
              const category = BOT_WEBHOOK_PROVIDER_META[view.provider].category
              const categoryTriggers = category === "im" ? imTriggers : webhookTriggers
              if (categoryTriggers.length === 0) {
                setSelectedTab(category)
                setView({ kind: "list" })
              } else {
                setView({ kind: "choose", category })
              }
            }}
            onCancel={() => setView({ kind: "list" })}
            onSubmitCreate={async (input) => {
              const created = await webhooksApi.createWebhook(input)
              setSelectedTab(created.webhook.category)
              if (created.webhook.provider === "wechat") {
                setView({ kind: "qr", webhookId: created.webhook.id, fallbackWebhook: created.webhook })
                if (created.webhook.machineOnline !== false) {
                  void webhooksApi.startImQr(created.webhook.id).catch(() => undefined)
                }
                return
              }
              if (created.webhook.provider === "telegram") {
                if (created.webhook.pairingCode) {
                  setView({
                    kind: "pair",
                    webhookId: created.webhook.id,
                    fallbackWebhook: created.webhook,
                  })
                  return
                }
                setView({ kind: "list" })
                const handle = created.webhook.botUsername
                  ? `@${created.webhook.botUsername.replace(/^@/, "")}`
                  : created.webhook.name
                toast.success(t("people.bots.connectedAsName", { name: handle }))
              } else if (created.webhookUrl || created.signingSecret) {
                setView({ kind: "list" })
                setRevealed({
                  heading: t("people.bots.nameIsReady", { name: created.webhook.name }),
                  webhook: created.webhook,
                  webhookUrl: created.webhookUrl,
                  signingSecret: created.signingSecret,
                })
              } else {
                setView({ kind: "list" })
                toast.success(t("people.bots.nameConnected", { name: created.webhook.name }))
              }
            }}
            onSubmitUpdate={async () => {}}
          />
        ) : view.kind === "edit" ? (
          <TriggerForm
            key={`edit:${view.webhook.id}`}
            botName={bot.name}
            provider={view.webhook.provider}
            webhook={view.webhook}
            pending={webhooksApi.updating}
            onDirtyChange={setFormDirty}
            onCancel={() => setView({ kind: "list" })}
            onSubmitCreate={async () => {}}
            onSubmitUpdate={async (webhookId, input) => {
              const updated = await webhooksApi.updateWebhook(webhookId, input)
              setView({ kind: "list" })
              if (updated.webhook.provider !== "telegram" && (updated.webhookUrl || updated.signingSecret)) {
                setRevealed({
                  heading: t("people.bots.verificationKeyCreated"),
                  webhook: updated.webhook,
                  webhookUrl: updated.webhookUrl,
                  signingSecret: updated.signingSecret ?? null,
                })
              } else {
                toast.success(t("people.bots.triggerUpdated"))
              }
            }}
          />
        ) : (
          <>
            {webhooksApi.isError && webhooksApi.data ? (
              <ConversationResolutionErrorFrame
                as="div"
                title={t("people.bots.couldNotRefreshTriggers")}
                retrying={webhooksApi.isFetching}
                onRetry={() => { void webhooksApi.refetch() }}
              />
            ) : null}

            {webhooksApi.isPending && !webhooksApi.data ? (
              <div className="space-y-4" aria-label={t("people.bots.loadingTriggers")} role="status">
                {[0, 1].map((index) => (
                  <div key={index} className="space-y-2 py-3">
                    <Skeleton className="h-5 w-40" />
                    <Skeleton className="h-4 w-56 max-w-full" />
                    <Skeleton className="h-8 w-48" />
                  </div>
                ))}
              </div>
            ) : webhooksApi.isError && !webhooksApi.data ? (
              <ConversationResolutionErrorFrame
                as="div"
                title={t("people.bots.couldNotLoadTriggers")}
                retrying={webhooksApi.isFetching}
                onRetry={() => { void webhooksApi.refetch() }}
              />
            ) : (
              <BotTriggersListPanel
                botName={bot.name}
                activeTab={activeTab}
                imTriggers={imTriggers}
                webhookTriggers={webhookTriggers}
                atLimit={atLimit}
                expandedDeliveriesId={expandedDeliveriesId}
                togglingWebhookId={webhooksApi.togglingWebhookId}
                testingWebhookId={webhooksApi.testingWebhookId}
                emptyState={(
                  <BotTriggerProviderChooser
                    category={activeTab}
                    canGoBack={false}
                    disabled={atLimit}
                    disabledReason={atLimit ? t("people.bots.maximumOfCountTriggersPerBot", { count: BOT_WEBHOOK_MAX_PER_BOT }) : undefined}
                    onSelect={(provider) => { setActionError(null); setView({ kind: "create", provider }) }}
                    onCancel={() => setView({ kind: "list" })}
                  />
                )}
                renderFilterBadges={(webhook) => <BotWebhookFilterBadges webhook={webhook} />}
                renderHistory={(webhook) => (
                  <TriggerHistoryPanel
                    botId={bot.id}
                    webhook={webhook}
                    allowingSenderKey={webhooksApi.allowingSenderKey}
                    onAllowSender={handleAllowSender}
                  />
                )}
                actions={{
                  onTabChange: (next) => { setActionError(null); setSelectedTab(next) },
                  onOpenCreate: (category) => { setActionError(null); setView({ kind: "choose", category }) },
                  onToggleEnabled: async (webhook, checked) => {
                    setActionError(null)
                    try {
                      await webhooksApi.updateWebhook(webhook.id, { enabled: checked })
                      toast.success(checked ? t("people.bots.nameEnabled", { name: webhook.name }) : t("people.bots.namePaused", { name: webhook.name }))
                    } catch (cause) {
                      if (!isAbortError(cause)) setActionError(getErrorMessage(cause, t("people.bots.couldNotUpdateTriggerStatusTry")))
                    }
                  },
                  onSendTest: handleSendTest,
                  onToggleDeliveries: (webhookId) => setExpandedDeliveriesId((current) => (current === webhookId ? null : webhookId)),
                  onEdit: (webhook) => { setActionError(null); setView({ kind: "edit", webhook }) },
                  onOpenPair: (webhook) => {
                    setActionError(null)
                    setView({ kind: "pair", webhookId: webhook.id, fallbackWebhook: webhook })
                    if (!webhook.pairingCode) void handleRefreshPairingCode(webhook.id).catch(() => undefined)
                  },
                  onOpenQr: (webhook) => { setActionError(null); setView({ kind: "qr", webhookId: webhook.id, fallbackWebhook: webhook }) },
                  onRotate: (webhook) => { setActionError(null); setConfirmRotate({ open: true, webhook }) },
                  onDelete: (webhook) => { setActionError(null); setConfirmDelete({ open: true, webhook }) },
                }}
              />
            )}

            {actionError ? (
              <p role="alert" className="text-sm text-destructive">
                {actionError}
              </p>
            ) : null}
          </>
        )}
      </CommunitySheet>

      <ConfirmDialog
        open={open && confirmDone.open}
        onOpenChange={(next) => setConfirmDone((current) => ({ ...current, open: next }))}
        title={confirmDone.title}
        description={confirmDone.description}
        confirmLabel={confirmDone.confirmLabel}
        confirmVariant="default"
        onConfirm={() => {
          setConfirmDone((current) => ({ ...current, open: false }))
          setRevealed(null)
        }}
      />

      <ConfirmDialog
        open={open && confirmRotate.open}
        onOpenChange={(next) => {
          if (!next && !webhooksApi.updating) {
            setConfirmRotate((current) => ({ ...current, open: false }))
          }
        }}
        title={t("people.bots.resetLinkForName2", { name: confirmRotate.webhook?.name ?? t("people.bots.triggerFallback") })}
        description={rotateDialogDescription}
        confirmLabel={t("people.bots.resetLink")}
        loadingLabel={t("people.bots.resetting")}
        confirmVariant="destructive"
        loading={webhooksApi.updating}
        onConfirm={async () => {
          const target = confirmRotate.webhook
          if (!target || webhooksApi.updating) return
          await runWebhookAction(
            t("people.bots.couldNotResetLinkTryAgain"),
            async () => {
              const rotated = await webhooksApi.updateWebhook(target.id, { rotateCredentials: true })
              setConfirmRotate((current) => ({ ...current, open: false }))
              if (rotated.webhook.provider === "telegram") {
                toast.success(t("people.bots.telegramLinkResetAndReRegistered"))
              } else {
                setRevealed({
                  heading: t("people.bots.linkReset"),
                  webhook: rotated.webhook,
                  webhookUrl: rotated.webhookUrl,
                  signingSecret: rotated.signingSecret ?? null,
                })
              }
            },
            () => setConfirmRotate((current) => ({ ...current, open: false })),
          )
        }}
      />

      <ConfirmDialog
        open={open && confirmDelete.open}
        onOpenChange={(next) => {
          if (!next && !webhooksApi.deleting) {
            setConfirmDelete((current) => ({ ...current, open: false }))
          }
        }}
        title={t("people.bots.deleteName2", { name: confirmDelete.webhook?.name ?? t("people.bots.triggerFallback") })}
        description={
          confirmDelete.webhook?.category === "im"
            ? t("people.bots.messagesFromThisAppWillStop", { bot: bot.name })
            : t("people.bots.thisTriggerLinkWillStopWorking")
        }
        confirmLabel={t("people.bots.deleteTrigger")}
        loadingLabel={t("todos.deleting")}
        confirmVariant="destructive"
        loading={webhooksApi.deleting}
        onConfirm={async () => {
          const target = confirmDelete.webhook
          if (!target || webhooksApi.deleting) return
          await runWebhookAction(
            t("people.bots.couldNotDeleteThisTriggerTry"),
            async () => {
              await webhooksApi.deleteWebhook(target.id)
              if (expandedDeliveriesId === target.id) setExpandedDeliveriesId(null)
              setConfirmDelete((current) => ({ ...current, open: false }))
              toast.success(t("people.bots.deletedName", { name: target.name }))
            },
            () => setConfirmDelete((current) => ({ ...current, open: false })),
          )
        }}
      />
    </>
  )
}
