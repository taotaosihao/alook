import { z } from "zod"

/** Sound of a phone call: 16-bit little-endian PCM at this rate. The phone sends two channels, the other person on the left and the owner on the right. It gets one back, the AI. */
export const PHONE_CALL_SAMPLE_RATE = 16_000
const MAX_TEXT = 1_000
const MAX_ENTRIES = 10

/** What the owner lets the AI do on one phone call. It lasts as long as the call does. The number stays on the phone. */
export const PhoneCallTaskSchema = z.object({
  goal: z.string().trim().min(1).max(MAX_TEXT),
  /** What the other person may be told. */
  facts: z.string().trim().max(MAX_TEXT),
})
export type PhoneCallTask = z.infer<typeof PhoneCallTaskSchema>

/** The owner's bot looks something up for a call. */
export const PhoneLookupRequestSchema = z.object({
  botUserId: z.string().min(1).max(128),
  /** Everything for one call goes to the same session of the bot. */
  callId: z.uuid(),
  language: z.enum(["zh-CN", "en-US"]),
  task: PhoneCallTaskSchema,
  /** Asked by the owner during the call. Without it the bot gathers what the call may need. */
  question: z.string().trim().min(1).max(500).optional(),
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
