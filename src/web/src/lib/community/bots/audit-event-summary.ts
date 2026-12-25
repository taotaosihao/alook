import type { AuditEvent, AuditKind } from "@/lib/community/models/audit"
import { currentDateLocale, translate, type MessageKey } from "@/lib/i18n"

const SUMMARY_BY_KIND: Record<AuditKind, MessageKey> = {
  cli_invocation: "people.audit.ranAnAction",
  tool_call: "people.audit.usedATool",
  text: "people.audit.completedTextOutput",
  thinking: "people.audit.updatedItsReasoning",
  turn_interrupt: "people.audit.stoppingCurrentReply",
  wake_trigger: "people.audit.wokeForANewMessage",
  session_reset: "people.audit.freshChatRequested",
  nap: "people.audit.startedAFreshChat",
  model_changed: "people.audit.modelChanged",
  provider_changed: "people.audit.aiAgentChanged",
  error: "people.audit.encounteredAnError",
}

/**
 * Concrete, bounded copy for the compact owner preview.
 *
 * Audit payloads can contain thinking text, filesystem paths, URLs, sender
 * handles, channel refs, model ids, and raw error messages. The preview is a
 * navigation surface rather than the full developer log, so only a plain-language
 * action or tool name is surfaced. Targets, arguments, thinking, paths, URLs,
 * and raw errors remain confined to the full activity log.
 */
export function summarizeAuditEvent(
  event: Pick<AuditEvent, "kind"> & Partial<Pick<AuditEvent, "payload">>,
): string {
  if (event.kind === "cli_invocation") return formatAlookAuditCommand(event.payload)
  if (event.kind === "tool_call") return formatAuditToolName(event.payload)
  if (event.kind === "wake_trigger") {
    const reason = event.payload && typeof event.payload === "object" && "reason" in event.payload
      ? event.payload.reason
      : null
    if (reason === "webhook") return translate("people.audit.wokeForATrigger")
    if (reason === "schedule") return translate("people.audit.wokeForAScheduledTask")
    if (reason === "im") return translate("people.audit.wokeForAChatMessage")
  }
  return translate(SUMMARY_BY_KIND[event.kind])
}

const ALOOK_ACTION_BY_SUBCOMMAND: Record<string, MessageKey> = {
  send: "people.audit.sentAMessage",
  externalSend: "people.audit.sentAMessage",
  read: "people.audit.readChannelHistory",
  resolve: "people.audit.readChannelHistory",
  reactAdd: "people.audit.reactedToAMessage",
  messagePropertyList: "people.audit.checkedMessageDetails",
  markSet: "people.audit.markedAMessage",
  markRemove: "people.audit.unmarkedAMessage",
  markList: "people.audit.checkedMarkedMessages",
  channelMember: "people.audit.checkedChannelMembers",
  attachmentUpload: "people.audit.uploadedAFile",
  attachmentDownload: "people.audit.downloadedAFile",
  listMembers: "people.audit.checkedServerMembers",
  listChannels: "people.audit.checkedChannels",
  listFriends: "people.audit.checkedFriends",
  friendRequest: "people.audit.sentAFriendRequest",
  friendRemove: "people.audit.removedAFriend",
  inboxPull: "people.audit.checkedInbox",
  inboxSnapshot: "people.audit.checkedInbox",
  profileBioUpdate: "people.audit.updatedProfile",
  profileAvatarUpdate: "people.audit.updatedProfile",
  commit: "people.audit.savedANote",
  memoryCommit: "people.audit.savedANote",
  pageWrite: "people.audit.updatedAPage",
  pageUpload: "people.audit.uploadedAPage",
  pageRead: "people.audit.readAPage",
  pageList: "people.audit.checkedPages",
  nap: "people.audit.startedAFreshChat",
}

export function formatAlookAuditCommand(payload: unknown): string {
  const subcommand = payload && typeof payload === "object" && "subcommand" in payload
    && typeof payload.subcommand === "string"
    ? payload.subcommand
    : null
  if (!subcommand) return translate("people.audit.ranAnAction")
  const propertyType = payload && typeof payload === "object" && "propertyType" in payload
    && (payload.propertyType === "emoji" || payload.propertyType === "tag" || payload.propertyType === "mark")
    ? payload.propertyType
    : null
  if (subcommand === "messagePropertySet") {
    if (propertyType === "emoji") return translate("people.audit.reactedToAMessage")
    if (propertyType === "mark") return translate("people.audit.markedAMessage")
    if (propertyType === "tag") return translate("people.audit.taggedAMessage")
    return translate("people.audit.updatedAMessage")
  }
  if (subcommand === "messagePropertyRemove") {
    if (propertyType === "emoji") return translate("people.audit.removedAReaction")
    if (propertyType === "mark") return translate("people.audit.unmarkedAMessage")
    if (propertyType === "tag") return translate("people.audit.removedATag")
    return translate("people.audit.updatedAMessage")
  }
  const mapped = ALOOK_ACTION_BY_SUBCOMMAND[subcommand]
  if (mapped) return translate(mapped)
  const words = wordsFromCamelCase(subcommand).trim()
  return words ? `${words.slice(0, 1).toUpperCase()}${words.slice(1)}` : translate("people.audit.ranAnAction")
}

export function formatAuditToolName(payload: unknown): string {
  const name = payload && typeof payload === "object" && "name" in payload
    && typeof payload.name === "string"
    ? payload.name.trim().toLowerCase()
    : ""
  return name || translate("people.bots.kindTool")
}

function wordsFromCamelCase(value: string): string {
  return value.replace(/([a-z\d])([A-Z])/g, "$1 $2").toLowerCase()
}

export function formatAuditPreviewTime(iso: string): string {
  const date = new Date(iso)
  return date.toLocaleTimeString(currentDateLocale(), {
    hour: "2-digit",
    minute: "2-digit",
  })
}
