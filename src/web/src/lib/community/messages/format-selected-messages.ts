import type { WorkTurnEmbed } from "@alook/shared"
import { runtimeLabel } from "@/lib/community/bots/runtime-label"
import { formatMessageTime } from "@/lib/community/format-time"
import { describePageType } from "@/lib/community/media/open-artifact"
import type { Attachment, RenderMsg } from "@/lib/community/models/message"
import { extractVisibleFinalText, formatWorkTurnCopyText } from "@/lib/community/work/work-turn-presentation"
import { translatePublic as translate } from "@/lib/i18n/public"

export function formatWorkTurnFallbackText(workTurn: WorkTurnEmbed): string {
  const finalAnswer = extractVisibleFinalText(workTurn.blocks)
  if (finalAnswer) return finalAnswer
  if (workTurn.error?.trim()) return workTurn.error.trim()
  const toolCount = workTurn.blocks.filter((b) => b.kind === "tool_call").length
  if (toolCount > 0) return toolCount === 1 ? translate("chat.work.toolCall") : translate("chat.work.toolCalls", { count: toolCount })
  if (workTurn.status === "interrupted") return translate("chat.common.stopped")
  return workTurn.status === "failed" ? translate("chat.common.replyFailed") : ""
}

function formatAttachmentSummary(attachment: Attachment): string {
  const label = attachment.kind === "image" ? translate("chat.common.image") : translate("chat.common.file")
  const name = attachment.name?.trim()
  return name ? translate("chat.media.fileFallback", { label, name }) : `[${label}]`
}

function formatMessageBody(message: RenderMsg): string {
  const text = message.workTurn
    ? formatWorkTurnCopyText(message.workTurn.blocks, message.content) || formatWorkTurnFallbackText(message.workTurn)
    : (message.content ?? "").trim()
  const attachmentLines = (message.attachments ?? [])
    .map(formatAttachmentSummary)
    .filter(Boolean)
  const pageLines = (message.pages ?? [])
    .map((page) => translate("chat.media.fileFallback", { label: describePageType(page.type).label, name: page.title }))
  const mediaLines = [...attachmentLines, ...pageLines]

  if (text && mediaLines.length > 0) {
    return `${text}\n${mediaLines.join("\n")}`
  }
  if (text) return text
  if (mediaLines.length > 0) return mediaLines.join("\n")
  return ""
}

function resolveMessageAuthor(
  message: RenderMsg,
  resolveAuthorName?: (userId: string) => string,
): string {
  if (message.workTurn) {
    return runtimeLabel(message.workTurn.runtime)
  }
  if (message.authorId) {
    const resolved = resolveAuthorName?.(message.authorId)?.trim()
    if (resolved) return resolved
  }
  const fallback = message.authorName?.trim()
  return fallback || translate("chat.common.deletedUser")
}

export function formatSelectedMessagesForCopy(
  messages: readonly RenderMsg[],
  options?: {
    resolveAuthorName?: (userId: string) => string
    formatTime?: (iso: string | undefined) => string
  },
): string {
  if (messages.length === 0) return ""

  if (messages.length === 1) {
    return formatMessageBody(messages[0]!)
  }

  const formatTime = options?.formatTime ?? formatMessageTime
  const blocks: string[] = []
  for (const message of messages) {
    const body = formatMessageBody(message)
    if (!body) continue
    const author = resolveMessageAuthor(message, options?.resolveAuthorName)
    const time = formatTime(message.createdAt).trim()
    const header = time ? `${author} (${time}):` : `${author}:`
    blocks.push(`${header}\n${body}`)
  }
  return blocks.join("\n\n")
}
