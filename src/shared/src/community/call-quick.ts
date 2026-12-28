import { z } from "zod"

/** The instant half of a call: a fast model answers at once, and the bot adds to it or corrects it later. */
export const CALL_QUICK_MAX_PICTURES = 3
export const CALL_QUICK_MAX_TURNS = 16
export const CALL_QUICK_MAX_TEXT = 1_000
const MAX_PICTURE_BASE64 = 200_000

export const CallPictureSchema = z.string().max(MAX_PICTURE_BASE64).regex(/^\/9j\/[A-Za-z0-9+/]+={0,2}$/)

/** What was said before, oldest first. */
export const CallTurnsSchema = z.array(z.object({
  role: z.enum(["user", "assistant"]),
  text: z.string().min(1).max(CALL_QUICK_MAX_TEXT),
})).max(CALL_QUICK_MAX_TURNS)

export const CallQuickRequestSchema = z.object({
  botUserId: z.string().min(1).max(100),
  text: z.string().trim().min(1).max(CALL_QUICK_MAX_TEXT),
  history: CallTurnsSchema,
  /** Base64 JPEGs of the camera or screen, oldest first. */
  pictures: z.array(CallPictureSchema).max(CALL_QUICK_MAX_PICTURES),
})

export type CallQuickRequest = z.infer<typeof CallQuickRequestSchema>
export type CallTurn = CallQuickRequest["history"][number]

/** A stored message with what was said and answered within a call. It belongs to the chat, but does not wake the bot. */
export const CALL_RECORD_MESSAGE_TYPE = "call_record"
export const CALL_RECORD_MAX_TURNS = 8
const CALL_RECORD_CHARS = 3_600

/** Kept in the chat without waking a bot. */
export function isQuietMessageType(type: string | null | undefined): boolean {
  return type === "system" || type === CALL_RECORD_MESSAGE_TYPE
}

export const CallRecordRequestSchema = z.object({
  botUserId: z.string().min(1).max(100),
  language: z.enum(["zh-CN", "en-US"]),
  turns: CallTurnsSchema.min(1).max(CALL_RECORD_MAX_TURNS),
  /** The same one when sending the same turns again, so that they are kept once. */
  nonce: z.uuid(),
})
export type CallRecordRequest = z.infer<typeof CallRecordRequestSchema>

export function callRecordText(botName: string, { language, turns }: Pick<CallRecordRequest, "language" | "turns">): string {
  const chinese = language === "zh-CN"
  const space = Math.floor(CALL_RECORD_CHARS / turns.length)
  const lines = turns.map(({ role, text }) => {
    const said = text.replace(/\s+/g, " ").trim()
    const name = role === "user" ? (chinese ? "我" : "Me") : botName.slice(0, 40)
    return `${name}${chinese ? "：" : ": "}${said.length > space ? `${said.slice(0, space - 1)}…` : said}`
  })
  return [chinese ? "📞 通话记录（已在通话中答复）" : "📞 Call record (already answered in the call)", ...lines].join("\n")
}
