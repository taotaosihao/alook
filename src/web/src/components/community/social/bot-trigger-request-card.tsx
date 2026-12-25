"use client"

import { useId, useState } from "react"
import {
  BOT_WEBHOOK_PROVIDER_META,
  BOT_WEBHOOK_SECRET_MAX_LENGTH,
  BOT_WEBHOOK_SECRET_MIN_LENGTH,
  BotTriggerDecisionSchema,
  isFeishuFamilyProvider,
  type BotTriggerRequestPayload,
  type BotWebhookProvider,
} from "@alook/shared"
import { Check, Smartphone, X } from "@/components/icons/lucide"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ScrollArea as OverlayScrollArea } from "@/components/ui/scroll-area"
import {
  CopyableWellField,
  DisclosureToggle,
  ExternalSecretSaveForm,
  ImPairingCodeWell,
  ImProviderCredentialFields,
  MonoInputField,
  SetupStepsList,
  TriggerProposalFilterDetails,
  triggerUrlLabel,
  WeChatQrStage,
} from "@/components/community/bots/bot-trigger-shared"
import { WebhookProviderIcon } from "@/components/community/bots/webhook-provider-icon"
import {
  useBotTriggerDecision,
  useBotTriggerRefreshPairingCode,
  useBotTriggerSaveExternalSecret,
  useBotTriggerStartImQr,
  type BotTriggerDecisionResponse,
} from "@/hooks/community/mutations/bot-trigger-request"
import { getErrorMessage } from "@/lib/api/client"
import { tid } from "@/lib/community/testids"
import { isAbortError } from "@/lib/errors"
import { cn } from "@/lib/utils"
import { translate, useT } from "@/lib/i18n"
import { richMessage } from "@/lib/i18n/rich-message"
import { localizedProviderMeta } from "../bots/webhook-provider-copy"

function actionEyebrow(request: BotTriggerRequestPayload, providerLabel: string): string {
  const pending = request.status === "pending"
  const isIm = request.category === "im"
  switch (request.action) {
    case "create":
      if (isIm) return translate(pending ? "people.social.newChat" : "people.social.chatConnection", { provider: providerLabel })
      return translate(pending ? "people.social.newApp" : "people.social.appTrigger", { provider: providerLabel })
    case "update":
      return pending ? translate("people.social.updateProviderTrigger", { provider: providerLabel }) : translate("people.social.providerTriggerUpdate", { provider: providerLabel })
    case "allow_sender":
      return pending ? translate("people.social.allowProviderSender", { provider: providerLabel }) : translate("people.social.providerSenderAccess", { provider: providerLabel })
    case "delete":
      return pending ? translate("people.social.deleteProviderTrigger", { provider: providerLabel }) : translate("people.social.providerTriggerRemoval", { provider: providerLabel })
  }
}

function approveButtonLabel(action: BotTriggerRequestPayload["action"], pending: boolean): string {
  switch (action) {
    case "create":
      return pending ? translate("people.common.creating") : translate("people.social.approveCreate")
    case "update":
      return pending ? translate("machines.updating") : translate("people.social.approveChanges")
    case "allow_sender":
      return pending ? translate("people.bots.allowing") : translate("people.social.allowSender")
    case "delete":
      return pending ? translate("todos.deleting") : translate("people.bots.deleteTrigger")
  }
}

function hasOtherUpdateFields(update: NonNullable<BotTriggerRequestPayload["update"]>): boolean {
  return (
    update.name !== undefined ||
    update.enabled !== undefined ||
    update.eventFilter !== undefined ||
    update.payloadFilter !== undefined ||
    update.coalesce !== undefined ||
    update.instruction !== undefined ||
    update.requireSecret !== undefined ||
    update.rotateCredentials === true ||
    update.feishuRegion !== undefined ||
    update.feishuAppId !== undefined ||
    update.accessPolicy !== undefined ||
    update.allowedSenders !== undefined ||
    update.requireMentionInGroups !== undefined ||
    update.regeneratePairingCode === true
  )
}

function providerAcceptsOwnerSecretsOnCard(
  action: BotTriggerRequestPayload["action"],
  provider: BotWebhookProvider,
  updateCredentials: boolean,
): boolean {
  const meta = BOT_WEBHOOK_PROVIDER_META[provider]
  if (action === "create") {
    if (provider === "telegram" || isFeishuFamilyProvider(provider) || provider === "slack") return true
    if (meta.category === "webhook" && meta.secretMode === "external") return true
    return false
  }
  if (action === "update" && updateCredentials) {
    return provider !== "wechat" && meta.secretMode !== "generated"
  }
  return false
}

function ProposalDetails({
  request,
  showFeishuAppIdRow,
}: {
  request: BotTriggerRequestPayload
  showFeishuAppIdRow: boolean
}) {
  const t = useT()
  const meta = localizedProviderMeta(request.provider)

  if (request.action === "create" && request.create) {
    const spec = request.create
    const badges: string[] = []
    if (spec.feishuRegion) {
      badges.push(spec.feishuRegion === "global" ? t("people.social.lark") : t("people.social.feishu"))
    }
    if (spec.accessPolicy) {
      badges.push(spec.accessPolicy === "anyone" ? t("people.social.anyoneCanMessage") : t("people.social.allowlistOnly"))
    }
    if (meta.category === "im" && meta.supportsGroups && spec.requireMentionInGroups !== undefined) {
      badges.push(spec.requireMentionInGroups ? t("people.social.groupsMentionOnly") : t("people.social.groupsAllMessages"))
    }
    if (spec.requireSecret === true) {
      badges.push(t("people.social.verificationKeyEnabled"))
    }
    if (request.provider === "wechat") {
      badges.push(t("people.social.11DmsViaQrLogin"))
    }

    const hasDetails =
      badges.length > 0 ||
      (showFeishuAppIdRow && Boolean(spec.feishuAppId)) ||
      (spec.allowedSenders && spec.allowedSenders.length > 0) ||
      (spec.eventFilter && spec.eventFilter.length > 0) ||
      Boolean(spec.payloadFilter?.rules.length) ||
      Boolean(spec.coalesce) ||
      Boolean(spec.instruction)

    if (!hasDetails) return null

    return (
      <div className="space-y-2 border-t border-border/60 pt-2.5 text-xs">
        {badges.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {badges.map((item) => (
              <Badge key={item} variant="secondary" className="font-normal">
                {item}
              </Badge>
            ))}
          </div>
        ) : null}

        {showFeishuAppIdRow && spec.feishuAppId ? (
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-muted-foreground">App ID</span>
            <span className="truncate font-mono text-foreground">{spec.feishuAppId}</span>
          </div>
        ) : null}

        {spec.allowedSenders && spec.allowedSenders.length > 0 ? (
          <div className="space-y-1">
            <p className="text-muted-foreground">
              {t("people.social.allowedSenders", { count: spec.allowedSenders.length })}
            </p>
            <div className="flex flex-wrap gap-1">
              {spec.allowedSenders.map((sender) => (
                <Badge key={sender} variant="outline" className="max-w-full truncate font-mono font-normal">
                  {sender}
                </Badge>
              ))}
            </div>
          </div>
        ) : null}

        <TriggerProposalFilterDetails
          mode="create"
          eventFilter={spec.eventFilter}
          payloadFilter={spec.payloadFilter}
          coalesce={spec.coalesce}
        />

        {spec.instruction ? (
          <div className="space-y-0.5 rounded-lg bg-muted/40 p-2">
            <p className="font-medium text-foreground">{t("people.social.instruction")}</p>
            <p className="wrap-anywhere whitespace-pre-wrap leading-5 text-muted-foreground">
              {spec.instruction}
            </p>
          </div>
        ) : null}
      </div>
    )
  }

  if (request.action === "update" && request.update) {
    const u = request.update
    const rows: Array<{ key: string; label: string; value: string; mono?: boolean }> = []
    if (u.name !== undefined) rows.push({ key: "name", label: t("pins.name"), value: u.name })
    if (u.enabled !== undefined) {
      rows.push({ key: "enabled", label: t("people.social.status"), value: u.enabled ? t("people.social.enableTrigger") : t("people.social.pauseTrigger") })
    }
    if (u.feishuRegion !== undefined) {
      rows.push({
        key: "feishuRegion",
        label: t("people.social.region"),
        value: u.feishuRegion === "global" ? t("people.social.lark") : t("people.social.feishu"),
      })
    }
    if (u.feishuAppId !== undefined) {
      rows.push({ key: "feishuAppId", label: "App ID", value: u.feishuAppId, mono: true })
    }
    if (u.accessPolicy !== undefined) {
      rows.push({
        key: "accessPolicy",
        label: t("people.social.access"),
        value: u.accessPolicy === "anyone" ? t("people.bots.anyone") : t("people.social.allowlistOnly"),
      })
    }
    if (u.requireMentionInGroups !== undefined) {
      rows.push({
        key: "requireMentionInGroups",
        label: t("people.social.groups"),
        value: u.requireMentionInGroups ? t("people.social.mentionOnly") : t("people.social.allMessages"),
      })
    }
    if (u.requireSecret !== undefined) {
      rows.push({
        key: "requireSecret",
        label: t("people.common.verificationKey"),
        value: u.requireSecret ? t("people.social.enable") : t("people.social.disable"),
      })
    }
    if (u.rotateCredentials) {
      rows.push({ key: "rotate", label: t("people.social.credentials"), value: t("people.social.rotateUrlVerificationKey") })
    }
    if (u.updateCredentials) {
      rows.push({ key: "updateCreds", label: t("people.social.credentials"), value: t("people.social.updateSecretOwnerInput") })
    }
    if (u.regeneratePairingCode) {
      rows.push({ key: "pairing", label: t("people.social.pairing"), value: t("people.social.generateNew6DigitCode") })
    }

    return (
      <div className="space-y-2 border-t border-border/60 pt-2.5 text-xs">
        <p className="font-medium text-foreground">{t("people.social.proposedChanges")}</p>
        {rows.length > 0 ? (
          <dl className="space-y-1.5">
            {rows.map((row) => (
              <div key={row.key} className="flex items-baseline justify-between gap-3">
                <dt className="shrink-0 text-muted-foreground">{row.label}</dt>
                <dd
                  className={cn(
                    "min-w-0 truncate text-right text-foreground",
                    row.mono && "font-mono",
                  )}
                >
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}

        <TriggerProposalFilterDetails
          mode="update"
          eventFilter={u.eventFilter}
          payloadFilter={u.payloadFilter}
          coalesce={u.coalesce}
        />

        {u.allowedSenders !== undefined ? (
          <div className="space-y-1">
            <p className="text-muted-foreground">
              {t("people.social.allowedSenders", { count: u.allowedSenders.length })}
            </p>
            {u.allowedSenders.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {u.allowedSenders.map((sender) => (
                  <Badge key={sender} variant="outline" className="max-w-full truncate font-mono font-normal">
                    {sender}
                  </Badge>
                ))}
              </div>
            ) : (
              <p className="text-foreground">{t("people.social.clearAllowlist")}</p>
            )}
          </div>
        ) : null}

        {u.instruction !== undefined ? (
          <div className="space-y-0.5 rounded-lg bg-muted/40 p-2">
            <p className="font-medium text-foreground">{t("people.social.instruction")}</p>
            <p className="wrap-anywhere whitespace-pre-wrap leading-5 text-muted-foreground">
              {u.instruction ? u.instruction : t("people.social.clearInstruction")}
            </p>
          </div>
        ) : null}
      </div>
    )
  }

  if (request.action === "allow_sender" && request.allowSender) {
    const { senderId, senderLabel, chatLabel } = request.allowSender
    return (
      <div className="space-y-1.5 border-t border-border/60 pt-2.5 text-xs">
        <div className="flex items-baseline justify-between gap-3">
          <span className="shrink-0 text-muted-foreground">{t("people.social.senderId")}</span>
          <span className="min-w-0 truncate font-mono text-foreground">{senderId}</span>
        </div>
        {senderLabel ? (
          <div className="flex items-baseline justify-between gap-3">
            <span className="shrink-0 text-muted-foreground">{t("people.social.sender")}</span>
            <span className="min-w-0 truncate text-foreground">{senderLabel}</span>
          </div>
        ) : null}
        {chatLabel ? (
          <div className="flex items-baseline justify-between gap-3">
            <span className="shrink-0 text-muted-foreground">{t("people.social.chatRow")}</span>
            <span className="min-w-0 truncate text-foreground">{chatLabel}</span>
          </div>
        ) : null}
      </div>
    )
  }

  if (request.action === "delete" && request.status === "pending") {
    return (
      <div className="rounded-lg border border-destructive/25 bg-destructive/5 p-2.5 text-xs leading-5 text-destructive">
        {richMessage(t("people.social.removeWarning", { provider: meta.label }), {
          name: <span className="font-medium">{request.targetName}</span>,
        })}
      </div>
    )
  }

  return null
}

export function BotTriggerRequestCard({
  request,
  messageId,
  viewerUserId,
}: {
  request: BotTriggerRequestPayload
  messageId: string
  viewerUserId?: string
}) {
  const t = useT()
  const idPrefix = useId()
  const decide = useBotTriggerDecision()
  const saveExternalSecret = useBotTriggerSaveExternalSecret(request.requesterId)
  const refreshPairing = useBotTriggerRefreshPairingCode(request.requesterId)
  const startImQr = useBotTriggerStartImQr(request.requesterId)

  const [localDecision, setLocalDecision] = useState<BotTriggerDecisionResponse | null>(null)
  const [validationError, setValidationError] = useState<string | null>(null)

  const [botToken, setBotToken] = useState("")
  const [signingSecret, setSigningSecret] = useState("")
  const [feishuAppId, setFeishuAppId] = useState(
    () => request.create?.feishuAppId ?? request.update?.feishuAppId ?? "",
  )
  const [feishuAppSecret, setFeishuAppSecret] = useState("")
  const [feishuVerificationToken, setFeishuVerificationToken] = useState("")
  const [feishuEncryptKey, setFeishuEncryptKey] = useState("")

  const [postExternalSecret, setPostExternalSecret] = useState("")
  const [postExternalSecretSaved, setPostExternalSecretSaved] = useState(false)
  const [postSetupStepsOpen, setPostSetupStepsOpen] = useState(false)

  const [pairingOverride, setPairingOverride] = useState<string | null>(null)
  const [pairingRefreshError, setPairingRefreshError] = useState<string | null>(null)

  const [qrOpen, setQrOpen] = useState(false)
  const [qrStartError, setQrStartError] = useState<string | null>(null)

  const matchedDecision =
    localDecision?.botTrigger.requestId === request.requestId ? localDecision : null
  const effectiveRequest =
    request.status !== "pending" ? request : (matchedDecision?.botTrigger ?? request)
  const meta = localizedProviderMeta(effectiveRequest.provider)
  const pending = effectiveRequest.status === "pending"
  const isOwner = viewerUserId === effectiveRequest.ownerUserId
  const actionable = pending && isOwner

  const isUpdateCredentials =
    effectiveRequest.action === "update" && Boolean(effectiveRequest.update?.updateCredentials)
  const showSecretInputs =
    actionable &&
    providerAcceptsOwnerSecretsOnCard(
      effectiveRequest.action,
      effectiveRequest.provider,
      isUpdateCredentials,
    )

  const mutationError = actionable && !isAbortError(decide.error) ? decide.error : null
  const displayError = validationError ?? mutationError?.message ?? null

  const triggerId =
    matchedDecision?.webhook?.id ??
    effectiveRequest.result?.triggerId ??
    effectiveRequest.targetTriggerId ??
    null
  const revealedUrl = matchedDecision?.webhookUrl
  const revealedSecret = matchedDecision?.signingSecret ?? null
  const needsPostExternalSecret =
    effectiveRequest.action === "create" &&
    meta.category === "webhook" &&
    meta.secretMode === "external"
  const hasSavedExternalSecret =
    postExternalSecretSaved || Boolean(matchedDecision?.webhook?.hasSigningSecret)
  const showCredentialsPanel =
    effectiveRequest.status === "approved" &&
    Boolean(revealedUrl || revealedSecret || (matchedDecision && needsPostExternalSecret))

  const activePairingCode =
    pairingOverride ?? matchedDecision?.pairingCode ?? matchedDecision?.webhook?.pairingCode ?? null
  const botUsername =
    matchedDecision?.webhook?.botUsername ?? effectiveRequest.result?.botUsername ?? null
  const showPairingPanel =
    effectiveRequest.status === "approved" && Boolean(activePairingCode)

  const isWeChatApproved =
    effectiveRequest.status === "approved" &&
    effectiveRequest.provider === "wechat" &&
    effectiveRequest.action !== "delete" &&
    isOwner &&
    Boolean(triggerId)

  const triggerStartWeChatQr = async (targetTriggerId: string) => {
    setQrStartError(null)
    try {
      await startImQr.mutateAsync({ triggerId: targetTriggerId })
    } catch (cause) {
      if (!isAbortError(cause)) {
        setQrStartError(getErrorMessage(cause, t("people.bots.couldNotGenerateAWechatQr")))
      }
    }
  }

  const handleDecline = async () => {
    if (decide.isPending) return
    setValidationError(null)
    try {
      const res = await decide.mutateAsync({
        requestId: effectiveRequest.requestId,
        messageId,
        decision: "decline",
      })
      setLocalDecision(res)
    } catch {
      // Displayed via decide.error
    }
  }

  const handleApprove = async () => {
    if (decide.isPending) return
    setValidationError(null)

    const trimmedBotToken = botToken.trim()
    const trimmedSigningSecret = signingSecret.trim()
    const trimmedFeishuAppId = feishuAppId.trim()
    const trimmedFeishuAppSecret = feishuAppSecret.trim()
    const trimmedFeishuVerifyToken = feishuVerificationToken.trim()
    const trimmedFeishuEncryptKey = feishuEncryptKey.trim()

    if (effectiveRequest.action === "create") {
      if (effectiveRequest.provider === "telegram" && !trimmedBotToken) {
        setValidationError(t("people.social.telegramBotTokenIsRequired"))
        return
      }
      if (isFeishuFamilyProvider(effectiveRequest.provider)) {
        if (!trimmedFeishuAppId) {
          setValidationError(t("people.social.providerAppIdIsRequired", { provider: meta.label }))
          return
        }
        if (!trimmedFeishuAppSecret) {
          setValidationError(t("people.social.providerAppSecretIsRequired", { provider: meta.label }))
          return
        }
      }
      if (effectiveRequest.provider === "slack") {
        if (trimmedSigningSecret.length < BOT_WEBHOOK_SECRET_MIN_LENGTH) {
          setValidationError(
            t("people.social.slackSigningSecretMustBeAt", { count: BOT_WEBHOOK_SECRET_MIN_LENGTH }),
          )
          return
        }
        if (!trimmedBotToken) {
          setValidationError(t("people.bots.slackBotUserOauthTokenXoxb"))
          return
        }
      }
      if (
        meta.category === "webhook" &&
        meta.secretMode === "external" &&
        trimmedSigningSecret.length > 0 &&
        trimmedSigningSecret.length < BOT_WEBHOOK_SECRET_MIN_LENGTH
      ) {
        setValidationError(
          t("people.social.verificationKeyMustBeAtLeast", { count: BOT_WEBHOOK_SECRET_MIN_LENGTH }),
        )
        return
      }
    } else if (isUpdateCredentials) {
      if (
        trimmedSigningSecret.length > 0 &&
        trimmedSigningSecret.length < BOT_WEBHOOK_SECRET_MIN_LENGTH
      ) {
        setValidationError(
          t("people.social.verificationKeyMustBeAtLeast", { count: BOT_WEBHOOK_SECRET_MIN_LENGTH }),
        )
        return
      }
      const anyCredentialProvided = Boolean(
        trimmedBotToken ||
          trimmedSigningSecret ||
          trimmedFeishuAppId ||
          trimmedFeishuAppSecret ||
          trimmedFeishuVerifyToken ||
          trimmedFeishuEncryptKey,
      )
      if (!anyCredentialProvided && effectiveRequest.update && !hasOtherUpdateFields(effectiveRequest.update)) {
        setValidationError(t("people.social.enterAtLeastOneUpdatedCredential"))
        return
      }
    }

    const decisionBody = {
      decision: "approve" as const,
      ...(trimmedSigningSecret ? { signingSecret: trimmedSigningSecret } : {}),
      ...(trimmedBotToken ? { botToken: trimmedBotToken } : {}),
      ...(trimmedFeishuAppId &&
      isFeishuFamilyProvider(effectiveRequest.provider) &&
      (effectiveRequest.action === "create" || isUpdateCredentials)
        ? { feishuAppId: trimmedFeishuAppId }
        : {}),
      ...(trimmedFeishuAppSecret ? { feishuAppSecret: trimmedFeishuAppSecret } : {}),
      ...(trimmedFeishuVerifyToken ? { feishuVerificationToken: trimmedFeishuVerifyToken } : {}),
      ...(trimmedFeishuEncryptKey ? { feishuEncryptKey: trimmedFeishuEncryptKey } : {}),
    }

    const parsedBody = BotTriggerDecisionSchema.safeParse(decisionBody)
    if (!parsedBody.success) {
      setValidationError(parsedBody.error.issues[0]?.message ?? t("people.social.checkTheCredentialsAndTryAgain"))
      return
    }

    try {
      const res = await decide.mutateAsync({
        requestId: effectiveRequest.requestId,
        messageId,
        ...parsedBody.data,
      })
      setLocalDecision(res)
      if (res.webhook?.hasSigningSecret) {
        setPostExternalSecretSaved(true)
      }
      const createdTriggerId = res.webhook?.id ?? res.botTrigger.result?.triggerId ?? null
      if (
        res.botTrigger.status === "approved" &&
        res.botTrigger.provider === "wechat" &&
        res.botTrigger.action === "create" &&
        createdTriggerId
      ) {
        setQrOpen(true)
        if (res.webhook?.machineOnline !== false) {
          void triggerStartWeChatQr(createdTriggerId)
        }
      }
    } catch {
      // Displayed via decide.error; card stays pending so owner can retry.
    }
  }

  const handleRefreshPairing = async () => {
    if (!triggerId || refreshPairing.isPending) return
    setPairingRefreshError(null)
    try {
      const updated = await refreshPairing.mutateAsync({ triggerId })
      if (updated.webhook.pairingCode) {
        setPairingOverride(updated.webhook.pairingCode)
      }
    } catch (cause) {
      if (!isAbortError(cause)) {
        setPairingRefreshError(
          getErrorMessage(cause, t("people.bots.couldNotGenerateANewPairing")),
        )
      }
    }
  }

  const urlLabel = triggerUrlLabel(effectiveRequest.provider)
  const displayName = effectiveRequest.result?.name ?? effectiveRequest.targetName

  const cardBody = (
    <article
      className="relative flex w-full min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-3.5"
      aria-label={displayName}
    >
      <div className="flex items-start gap-3">
        <div className="grid size-10 shrink-0 place-items-center rounded-xl border border-border/70 bg-secondary/50">
          <WebhookProviderIcon provider={effectiveRequest.provider} className="size-5" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-xs font-medium text-muted-foreground">
              {actionEyebrow(effectiveRequest, meta.label)}
            </span>
            {!pending ? (
              <Badge
                variant="secondary"
                className={
                  effectiveRequest.status === "approved"
                    ? "shrink-0 gap-1 text-approval-pass"
                    : "shrink-0 gap-1 text-destructive"
                }
              >
                {effectiveRequest.status === "approved" ? (
                  <Check aria-hidden className="size-3" />
                ) : (
                  <X aria-hidden className="size-3" />
                )}
                {effectiveRequest.status === "approved" ? t("people.common.approved") : t("people.common.declined")}
              </Badge>
            ) : null}
          </div>
          <p
            title={displayName}
            className="truncate text-base font-semibold leading-snug tracking-tight text-foreground"
          >
            {displayName}
          </p>
        </div>
      </div>

      <OverlayScrollArea
        className="flex min-h-0 flex-col"
        viewportProps={{ tabIndex: 0, "aria-label": t("people.social.nameReason", { name: displayName }) }}
        viewportClassName="max-h-24 overscroll-y-contain rounded-sm pr-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <p className="wrap-anywhere whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">
          {effectiveRequest.reason}
        </p>
      </OverlayScrollArea>

      <ProposalDetails
        request={effectiveRequest}
        showFeishuAppIdRow={!showSecretInputs || !isFeishuFamilyProvider(effectiveRequest.provider)}
      />

      {showSecretInputs ? (
        <div className="space-y-3 border-t border-border/60 pt-3">
          {effectiveRequest.provider === "telegram" ||
          isFeishuFamilyProvider(effectiveRequest.provider) ||
          effectiveRequest.provider === "slack" ? (
            <ImProviderCredentialFields
              provider={effectiveRequest.provider}
              mode="card"
              isEdit={isUpdateCredentials}
              disabled={decide.isPending}
              idPrefix={idPrefix}
              testIds={{
                botToken: tid.botTriggerBotTokenInput,
                signingSecret: tid.botTriggerSigningSecretInput,
                feishuAppId: tid.botTriggerFeishuAppIdInput,
                feishuAppSecret: tid.botTriggerFeishuAppSecretInput,
                feishuVerificationToken: tid.botTriggerFeishuVerificationTokenInput,
                feishuEncryptKey: tid.botTriggerFeishuEncryptKeyInput,
              }}
              values={{ botToken, signingSecret, feishuAppId, feishuAppSecret, feishuVerificationToken, feishuEncryptKey }}
              onChange={(field, value) => ({
                botToken: setBotToken,
                signingSecret: setSigningSecret,
                feishuAppId: setFeishuAppId,
                feishuAppSecret: setFeishuAppSecret,
                feishuVerificationToken: setFeishuVerificationToken,
                feishuEncryptKey: setFeishuEncryptKey,
              }[field](value))}
            />
          ) : (
            <>
              <MonoInputField
                id={`${idPrefix}-webhook-secret`}
                label={
                  isUpdateCredentials
                    ? t("people.social.newVerificationKey")
                    : t("people.social.verificationKeyOptionalOrPasteAfter")
                }
                testId={tid.botTriggerSigningSecretInput}
                value={signingSecret}
                onChange={setSigningSecret}
                maxLength={BOT_WEBHOOK_SECRET_MAX_LENGTH}
                placeholder={meta.secretPlaceholder}
                disabled={decide.isPending}
                compact
              />
              {!isUpdateCredentials ? (
                <p className="text-xs leading-5 text-muted-foreground">
                  {t("people.social.approveFirst", { provider: meta.label })}
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {showCredentialsPanel ? (
        <div
          data-testid={tid.botTriggerCredentialsPanel}
          className="space-y-3 border-t border-border/60 pt-3"
        >
          {revealedUrl || revealedSecret ? (
            <p className="text-xs leading-5 text-muted-foreground">
              {t("people.social.copyNowNotSavedInChat")}
            </p>
          ) : null}

          {revealedUrl ? (
            <CopyableWellField
              id={`${idPrefix}-revealed-url`}
              label={urlLabel}
              value={revealedUrl}
              testId={tid.botTriggerUrlValue}
              compact
            />
          ) : null}

          {revealedSecret ? (
            <CopyableWellField
              id={`${idPrefix}-revealed-secret`}
              label={t("people.common.verificationKey")}
              value={revealedSecret}
              testId={tid.botTriggerSecretValue}
              compact
            />
          ) : null}

          {needsPostExternalSecret && (hasSavedExternalSecret || (isOwner && triggerId)) ? (
            <ExternalSecretSaveForm
              id={`${idPrefix}-post-external-secret`}
              provider={effectiveRequest.provider}
              saved={hasSavedExternalSecret}
              saving={saveExternalSecret.isPending}
              value={postExternalSecret}
              onChange={setPostExternalSecret}
              onSave={async (secret) => {
                if (!triggerId) return
                await saveExternalSecret.mutateAsync({ triggerId, signingSecret: secret })
                setPostExternalSecretSaved(true)
              }}
              inputTestId={tid.botTriggerExternalSecretInput}
              saveTestId={tid.botTriggerExternalSecretSave}
              compact
            />
          ) : null}

          {meta.setupSteps.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <DisclosureToggle
                open={postSetupStepsOpen}
                onToggle={() => setPostSetupStepsOpen((open) => !open)}
                label={t("people.social.setupStepsForProvider", { provider: meta.label })}
                compact
              />
              {postSetupStepsOpen ? (
                <SetupStepsList label={meta.label} steps={meta.setupSteps} boxed />
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {showPairingPanel && activePairingCode ? (
        <div
          data-testid={tid.botTriggerPairingPanel}
          className="space-y-2.5 border-t border-border/60 pt-3"
        >
          <ImPairingCodeWell
            sourceKey={`bot-trigger-pair:${effectiveRequest.provider}:${activePairingCode}`}
            provider={effectiveRequest.provider}
            code={activePairingCode}
            botUsername={botUsername}
            refreshing={refreshPairing.isPending}
            refreshError={pairingRefreshError}
            onRefresh={() => {
              void handleRefreshPairing()
            }}
            codeTestId={tid.botTriggerPairingCode}
            refreshTestId={tid.botTriggerPairingRefresh}
            compact
          />
        </div>
      ) : null}

      {isWeChatApproved && triggerId ? (
        qrOpen ? (
          <div
            data-testid={tid.botTriggerQrPanel}
            className="space-y-3 border-t border-border/60 pt-3"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-foreground">{t("people.social.linkWechatViaQr")}</p>
              <span className="text-xs text-muted-foreground">{t("people.social.11DmsOnly")}</span>
            </div>
            <WeChatQrStage
              botId={effectiveRequest.requesterId}
              triggerId={triggerId}
              machineName={matchedDecision?.webhook?.machineName ?? null}
              machineOnline={matchedDecision?.webhook?.machineOnline ?? null}
              starting={startImQr.isPending}
              startError={qrStartError}
              onGenerate={() => {
                void triggerStartWeChatQr(triggerId)
              }}
              svgTestId={tid.botTriggerQrSvg}
              statusTestId={tid.botTriggerQrStatus}
              generateTestId={tid.botTriggerQrGenerate}
              compact
            />
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2.5">
            <span className="text-xs text-muted-foreground">
              {effectiveRequest.result?.connectionStatus === "connected"
                ? t("people.social.wechatConnected")
                : t("people.social.finishLinkingWechatOnYourPhone")}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 gap-1.5 text-xs"
              data-testid={tid.botTriggerQrOpen}
              onClick={() => {
                setQrOpen(true)
              }}
            >
              <Smartphone aria-hidden className="size-3.5" />
              {t("people.social.scanWechatQr")}
            </Button>
          </div>
        )
      ) : null}

      {effectiveRequest.status === "approved" &&
      !showCredentialsPanel &&
      !showPairingPanel &&
      !isWeChatApproved ? (
        <div className="border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
          {effectiveRequest.action === "delete"
            ? t("people.social.triggerDeleted")
            : effectiveRequest.action === "allow_sender"
              ? effectiveRequest.result?.added === false
                ? t("people.social.senderWasAlreadyAllowed")
                : t("people.social.senderAddedToAllowlist")
              : effectiveRequest.action === "update"
                ? t("people.social.changesApplied")
                : t("people.social.triggerCreated")}
        </div>
      ) : null}
    </article>
  )

  return (
    <section
      className="flex w-full max-w-100 min-w-0 flex-col gap-2"
      aria-label={t("people.social.botTriggerRequest")}
      data-testid={tid.botTriggerRequestCard}
      data-request-status={effectiveRequest.status}
      data-request-action={effectiveRequest.action}
    >
      {actionable ? (
        <form
          className="flex flex-col gap-2"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void handleApprove()
          }}
        >
          {cardBody}
          {displayError ? (
            <p role="alert" className="wrap-anywhere text-sm text-destructive">
              {displayError}
            </p>
          ) : null}
          <div className="flex justify-start gap-2" aria-busy={decide.isPending}>
            <Button
              type="submit"
              size="lg"
              variant={effectiveRequest.action === "delete" ? "destructive" : "default"}
              disabled={decide.isPending}
              data-testid={tid.botTriggerApprove}
            >
              {approveButtonLabel(
                effectiveRequest.action,
                decide.isPending && decide.variables?.decision === "approve",
              )}
            </Button>
            <Button
              type="button"
              size="lg"
              variant="ghost"
              disabled={decide.isPending}
              data-testid={tid.botTriggerDecline}
              onClick={() => {
                void handleDecline()
              }}
            >
              {decide.isPending && decide.variables?.decision === "decline"
                ? t("people.common.declining")
                : t("people.common.decline")}
            </Button>
          </div>
        </form>
      ) : (
        <>
          {cardBody}
          {pending ? (
            <p role="status" className="text-xs font-medium text-muted-foreground">
              {t("people.common.waitingForYourOwnersDecision")}
            </p>
          ) : null}
        </>
      )}
    </section>
  )
}
