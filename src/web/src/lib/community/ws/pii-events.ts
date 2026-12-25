import type { PiiResult, PiiSnapshot } from "@alook/shared"
import { translate } from "@/lib/i18n/translate"
import { communityKeys } from "@/lib/query-keys"
import type { BotPiiState } from "@/hooks/community/use-bot-pii"
import type { PresenceMachineEventContext } from "./handler-context"

function formatPreviewError(
  code: Extract<PiiResult, { status: "error" }>["code"],
  pluginId: string | undefined,
  snapshot: PiiSnapshot | undefined,
): string {
  const pluginName = pluginId ? snapshot?.plugins.find((plugin) => plugin.id === pluginId)?.name : undefined
  switch (code) {
    case "PII_INVALID_RESULT":
      return pluginName
        ? translate("people.pii.namedInvalidResult", { name: pluginName })
        : translate("people.pii.someInvalidResult")
    case "PII_PLUGIN_TIMEOUT":
      return pluginName
        ? translate("people.pii.namedTimeout", { name: pluginName })
        : translate("people.pii.someTimeout")
    case "PII_INVALID_SOURCE":
      return pluginName
        ? translate("people.pii.namedInvalidSource", { name: pluginName })
        : translate("people.pii.someInvalidSource")
    default:
      return pluginName
        ? translate("people.pii.namedFailed", { name: pluginName })
        : translate("people.pii.processFailed")
  }
}

export function handleBotPii(event: { machineId: string; botId: string; requestId: string; result: PiiResult }, { queryClient }: PresenceMachineEventContext) {
  const key = communityKeys.botPii(event.machineId, event.botId)
  const pending = queryClient.getQueryData<BotPiiState>(key)
  if (pending?.status !== "pending" || pending.requestId !== event.requestId) return
  const result = event.result
  const preview = pending.operation === "preview"
  if (result.status === "complete") {
    const hasVerdict = result.output !== undefined || result.triggeredFilters !== undefined
    queryClient.setQueryData<BotPiiState>(key, {
      requestId: event.requestId, operation: pending.operation, snapshot: result.snapshot,
      status: preview && !hasVerdict ? "error" : "complete",
      output: preview ? result.output : undefined,
      triggeredFilters: preview && hasVerdict ? result.triggeredFilters : undefined,
      error: preview && !hasVerdict ? translate("people.pii.resultUnreadable") : undefined,
    })
    return
  }
  const snapshot = result.snapshot ?? pending.snapshot
  queryClient.setQueryData<BotPiiState>(key, {
    requestId: event.requestId, operation: pending.operation, status: "error", snapshot,
    uncertain: !preview && !result.snapshot,
    error: result.code === "PII_CONFLICT" ? translate("people.pii.conflict")
      : result.code === "PII_PLUGIN_NOT_FOUND" ? translate("people.pii.pluginRemoved")
      : preview ? formatPreviewError(result.code, result.pluginId, snapshot)
      : translate("people.pii.unavailable"),
  })
}
