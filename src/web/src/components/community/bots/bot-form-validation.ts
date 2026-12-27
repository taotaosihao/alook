import { BOT_MODEL_NAME_MAX_LENGTH, requiresExplicitModel } from "@alook/shared"
import { dshModelRoute } from "@/lib/community/bots/dsh-model-route"
import { translate } from "@/lib/i18n"

export interface BotCreateRequiredFields {
  name: string
  machineId: string
  runtime: string
  model: string | null
}

export interface BotCreateFieldErrors {
  name?: string
  machineId?: string
  runtime?: string
  model?: string
}

export function validateBotCreateFields({
  name,
  machineId,
  runtime,
  model,
}: BotCreateRequiredFields): BotCreateFieldErrors {
  const errors: BotCreateFieldErrors = {}

  if (!name.trim()) {
    errors.name = translate("people.bots.nameIsRequired")
  }
  if (!machineId) {
    errors.machineId = translate("people.bots.pickAMachine")
  }
  if (!runtime) {
    errors.runtime = translate("people.bots.pickAnAiAgent")
  }
  errors.model = validateBotModel(model, runtime)

  return errors
}

export function hasBotCreateFieldErrors(errors: BotCreateFieldErrors): boolean {
  return Boolean(errors.name || errors.machineId || errors.runtime || errors.model)
}

export function validateBotModel(model: string | null, runtime?: string): string | undefined {
  if (requiresExplicitModel(runtime) && !model?.trim()) return translate("people.bots.chooseAModelBeforeSaving")
  if (model === null) return undefined
  if (model.trim().length === 0) return translate("people.bots.enterAModelName")
  if (runtime === "dsh" && !dshModelRoute(runtime, model)) return translate("people.bots.modelProviderRequired")
  if (model.length > BOT_MODEL_NAME_MAX_LENGTH) return translate("people.bots.modelNameMustBeCountCharacters", { count: BOT_MODEL_NAME_MAX_LENGTH })
  return undefined
}
