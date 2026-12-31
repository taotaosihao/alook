import { z } from "zod"

/** Sound of a phone call: 16-bit little-endian PCM at this rate. The phone sends two channels, the other person on the left and the owner on the right. It gets one back, the AI. */
export const PHONE_CALL_SAMPLE_RATE = 16_000
const MAX_TEXT = 1_000
const MAX_ENTRIES = 10
export const PHONE_CALL_MAX_EARLIER = 4_000

/** What the owner lets the AI do on one phone call. It lasts as long as the call does. The number stays on the phone. */
export const PhoneCallTaskSchema = z.object({
  /** What to ask, or what to look out for when the AI only listens. */
  goal: z.string().trim().min(1).max(MAX_TEXT),
  /** What the other person may be told. */
  facts: z.string().trim().max(MAX_TEXT),
  /** The AI says nothing on the call. It only writes to the owner. */
  listen: z.literal(true).optional(),
  /** The owner's standing wishes for calls in this app. */
  rules: z.string().trim().max(MAX_TEXT).optional(),
  /** What was said on this call before the AI began to speak. */
  earlier: z.string().trim().max(PHONE_CALL_MAX_EARLIER).optional(),
})
export type PhoneCallTask = z.infer<typeof PhoneCallTaskSchema>

/** The owner's bot looks something up during a call. */
export const PhoneLookupRequestSchema = z.object({
  botUserId: z.string().min(1).max(128),
  /** Everything for one call goes to the same session of the bot. */
  callId: z.uuid(),
  language: z.enum(["zh-CN", "en-US"]),
  task: PhoneCallTaskSchema,
  question: z.string().trim().min(1).max(500),
  /** The other person wanted to know it, not the owner. */
  byOther: z.literal(true).optional(),
})

/** Something said on a phone call. `user` is the other person, `assistant` the AI. */
export type PhoneWords = { role: "user" | "assistant" | "owner"; text: string }

const entry = z.string().catch("").transform((text) => text.trim().slice(0, MAX_TEXT))
const entries = z.array(entry).catch([]).transform((list) => list.filter(Boolean).slice(0, MAX_ENTRIES))
const answer = z.object({ question: entry, answer: entry, quote: entry }).catch({ question: "", answer: "", quote: "" })

/** What came out of a phone call. A draft for the owner, stored nowhere. One odd entry from the model does not spoil the rest. */
export const PhoneCallReportSchema = z.object({
  /** Clearly answered, each with the words it rests on. */
  confirmed: z.array(answer).catch([]).transform((list) => list.filter((one) => one.question && one.answer).slice(0, MAX_ENTRIES)),
  /** Not asked, or not clearly answered. */
  open: entries,
  /** For the owner to decide or to do. */
  owner: entries,
})
export type PhoneCallReport = z.infer<typeof PhoneCallReportSchema>
