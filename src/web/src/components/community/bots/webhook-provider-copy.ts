import { BOT_WEBHOOK_PROVIDER_META, type BotWebhookProvider, type BotWebhookSummary } from "@alook/shared"
import { translate, type MessageKey } from "@/lib/i18n"

type ProviderCopyKeys = {
  label: MessageKey
  shortDescription: MessageKey
  defaultNamePlaceholder: MessageKey
  secretPlaceholder?: MessageKey
  setupSteps: readonly MessageKey[]
}

const PROVIDER_COPY: Record<BotWebhookProvider, ProviderCopyKeys> = {
  telegram: {
    label: "people.providers.telegram.label",
    shortDescription: "people.providers.telegram.description",
    defaultNamePlaceholder: "people.providers.telegram.namePlaceholder",
    setupSteps: ["people.providers.telegram.step1", "people.providers.telegram.step2", "people.providers.telegram.step3"],
  },
  feishu: {
    label: "people.providers.feishu.label",
    shortDescription: "people.providers.feishu.description",
    defaultNamePlaceholder: "people.providers.feishu.namePlaceholder",
    secretPlaceholder: "people.providers.feishu.secretPlaceholder",
    setupSteps: ["people.providers.feishu.step1", "people.providers.feishu.step2", "people.providers.feishu.step3"],
  },
  lark: {
    label: "people.providers.lark.label",
    shortDescription: "people.providers.lark.description",
    defaultNamePlaceholder: "people.providers.lark.namePlaceholder",
    secretPlaceholder: "people.providers.lark.secretPlaceholder",
    setupSteps: ["people.providers.lark.step1", "people.providers.lark.step2", "people.providers.lark.step3"],
  },
  slack: {
    label: "people.providers.slack.label",
    shortDescription: "people.providers.slack.description",
    defaultNamePlaceholder: "people.providers.slack.namePlaceholder",
    secretPlaceholder: "people.providers.slack.secretPlaceholder",
    setupSteps: ["people.providers.slack.step1", "people.providers.slack.step2", "people.providers.slack.step3"],
  },
  wechat: {
    label: "people.providers.wechat.label",
    shortDescription: "people.providers.wechat.description",
    defaultNamePlaceholder: "people.providers.wechat.namePlaceholder",
    setupSteps: ["people.providers.wechat.step1", "people.providers.wechat.step2", "people.providers.wechat.step3"],
  },
  github: {
    label: "people.providers.github.label",
    shortDescription: "people.providers.github.description",
    defaultNamePlaceholder: "people.providers.github.namePlaceholder",
    setupSteps: ["people.providers.github.step1", "people.providers.github.step2", "people.providers.github.step3"],
  },
  linear: {
    label: "people.providers.linear.label",
    shortDescription: "people.providers.linear.description",
    defaultNamePlaceholder: "people.providers.linear.namePlaceholder",
    setupSteps: ["people.providers.linear.step1", "people.providers.linear.step2", "people.providers.linear.step3"],
  },
  sentry: {
    label: "people.providers.sentry.label",
    shortDescription: "people.providers.sentry.description",
    defaultNamePlaceholder: "people.providers.sentry.namePlaceholder",
    secretPlaceholder: "people.providers.sentry.secretPlaceholder",
    setupSteps: ["people.providers.sentry.step1", "people.providers.sentry.step2", "people.providers.sentry.step3"],
  },
  stripe: {
    label: "people.providers.stripe.label",
    shortDescription: "people.providers.stripe.description",
    defaultNamePlaceholder: "people.providers.stripe.namePlaceholder",
    setupSteps: ["people.providers.stripe.step1", "people.providers.stripe.step2", "people.providers.stripe.step3"],
  },
  vercel: {
    label: "people.providers.vercel.label",
    shortDescription: "people.providers.vercel.description",
    defaultNamePlaceholder: "people.providers.vercel.namePlaceholder",
    secretPlaceholder: "people.providers.vercel.secretPlaceholder",
    setupSteps: ["people.providers.vercel.step1", "people.providers.vercel.step2", "people.providers.vercel.step3"],
  },
  gitlab: {
    label: "people.providers.gitlab.label",
    shortDescription: "people.providers.gitlab.description",
    defaultNamePlaceholder: "people.providers.gitlab.namePlaceholder",
    setupSteps: ["people.providers.gitlab.step1", "people.providers.gitlab.step2", "people.providers.gitlab.step3"],
  },
  openai: {
    label: "people.providers.openai.label",
    shortDescription: "people.providers.openai.description",
    defaultNamePlaceholder: "people.providers.openai.namePlaceholder",
    setupSteps: ["people.providers.openai.step1", "people.providers.openai.step2", "people.providers.openai.step3"],
  },
  resend: {
    label: "people.providers.resend.label",
    shortDescription: "people.providers.resend.description",
    defaultNamePlaceholder: "people.providers.resend.namePlaceholder",
    setupSteps: ["people.providers.resend.step1", "people.providers.resend.step2", "people.providers.resend.step3"],
  },
  clerk: {
    label: "people.providers.clerk.label",
    shortDescription: "people.providers.clerk.description",
    defaultNamePlaceholder: "people.providers.clerk.namePlaceholder",
    setupSteps: ["people.providers.clerk.step1", "people.providers.clerk.step2", "people.providers.clerk.step3"],
  },
  polar: {
    label: "people.providers.polar.label",
    shortDescription: "people.providers.polar.description",
    defaultNamePlaceholder: "people.providers.polar.namePlaceholder",
    setupSteps: ["people.providers.polar.step1", "people.providers.polar.step2", "people.providers.polar.step3"],
  },
  cloudflare: {
    label: "people.providers.cloudflare.label",
    shortDescription: "people.providers.cloudflare.description",
    defaultNamePlaceholder: "people.providers.cloudflare.namePlaceholder",
    secretPlaceholder: "people.providers.cloudflare.secretPlaceholder",
    setupSteps: ["people.providers.cloudflare.step1", "people.providers.cloudflare.step2", "people.providers.cloudflare.step3"],
  },
  grafana: {
    label: "people.providers.grafana.label",
    shortDescription: "people.providers.grafana.description",
    defaultNamePlaceholder: "people.providers.grafana.namePlaceholder",
    secretPlaceholder: "people.providers.grafana.secretPlaceholder",
    setupSteps: ["people.providers.grafana.step1", "people.providers.grafana.step2", "people.providers.grafana.step3"],
  },
  datadog: {
    label: "people.providers.datadog.label",
    shortDescription: "people.providers.datadog.description",
    defaultNamePlaceholder: "people.providers.datadog.namePlaceholder",
    secretPlaceholder: "people.providers.datadog.secretPlaceholder",
    setupSteps: ["people.providers.datadog.step1", "people.providers.datadog.step2", "people.providers.datadog.step3"],
  },
  n8n: {
    label: "people.providers.n8n.label",
    shortDescription: "people.providers.n8n.description",
    defaultNamePlaceholder: "people.providers.n8n.namePlaceholder",
    secretPlaceholder: "people.providers.n8n.secretPlaceholder",
    setupSteps: ["people.providers.n8n.step1", "people.providers.n8n.step2", "people.providers.n8n.step3"],
  },
  generic: {
    label: "people.providers.generic.label",
    shortDescription: "people.providers.generic.description",
    defaultNamePlaceholder: "people.providers.generic.namePlaceholder",
    secretPlaceholder: "people.providers.generic.secretPlaceholder",
    setupSteps: ["people.providers.generic.step1", "people.providers.generic.step2"],
  },
}

/** Provider metadata with its copy in the current language. Never send this `label` to the server. */
export function localizedProviderMeta(provider: BotWebhookProvider) {
  const meta = BOT_WEBHOOK_PROVIDER_META[provider]
  const copy = PROVIDER_COPY[provider]
  return {
    ...meta,
    label: translate(copy.label),
    shortDescription: translate(copy.shortDescription),
    defaultNamePlaceholder: translate(copy.defaultNamePlaceholder),
    secretPlaceholder: copy.secretPlaceholder ? translate(copy.secretPlaceholder) : meta.secretPlaceholder,
    setupSteps: copy.setupSteps.map((key) => translate(key)),
  }
}

export function rotateLinkDescriptionKey(
  webhook: Pick<BotWebhookSummary, "provider" | "category" | "hasSigningSecret">,
): MessageKey {
  if (webhook.provider === "telegram") return "people.bots.alookWillCreateANewPrivate"
  const { secretMode } = BOT_WEBHOOK_PROVIDER_META[webhook.provider]
  if (secretMode === "generated" || (secretMode === "optional" && webhook.hasSigningSecret)) {
    return "people.bots.theCurrentLinkAndVerificationKey"
  }
  if ((secretMode === "external" || webhook.category === "im") && webhook.hasSigningSecret) {
    return "people.bots.theCurrentLinkWillStopWorking"
  }
  return "people.bots.theCurrentLinkWillStopWorking2"
}
