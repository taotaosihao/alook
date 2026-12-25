import { z } from "zod"

/** The instant half of a call: a fast model answers at once, and the bot adds to it or corrects it later. */
export const CALL_QUICK_MAX_PICTURES = 3
export const CALL_QUICK_MAX_TURNS = 16
export const CALL_QUICK_MAX_TEXT = 1_000
const MAX_PICTURE_BASE64 = 200_000

export const CallQuickRequestSchema = z.object({
  botUserId: z.string().min(1).max(100),
  text: z.string().trim().min(1).max(CALL_QUICK_MAX_TEXT),
  /** What was said before, oldest first. */
  history: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    text: z.string().min(1).max(CALL_QUICK_MAX_TEXT),
  })).max(CALL_QUICK_MAX_TURNS),
  /** Base64 JPEGs of the camera or screen, oldest first. */
  pictures: z.array(z.string().max(MAX_PICTURE_BASE64).regex(/^\/9j\/[A-Za-z0-9+/]+={0,2}$/)).max(CALL_QUICK_MAX_PICTURES),
})

export type CallQuickRequest = z.infer<typeof CallQuickRequestSchema>
export type CallTurn = CallQuickRequest["history"][number]
