import { z } from "zod";
import type { MeetingBotState } from "./meeting";

/** Sound of a meeting: mono 16-bit little-endian PCM. */
export const MEETING_SOUND_RATE = 16_000;
export const MEETING_SOUND_BYTES_PER_MS = MEETING_SOUND_RATE * 2 / 1_000;
/** What a recorder keeps while the connection is gone. */
export const MEETING_SOUND_KEPT_MS = 5 * 60_000;

export const MeetingPreparationSchema = z.strictObject({
  meetingId: z.string().min(1).max(128),
  ownerUserId: z.string().min(1).max(128),
  transcriberId: z.string().max(32),
  language: z.string().max(12),
  terms: z.array(z.string().max(40)).max(50),
});
export type MeetingPreparation = z.infer<typeof MeetingPreparationSchema>;

/** Everything else a recorder sends is sound, following on from where `ready` said it is. */
export const MeetingClientMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("record") }),
  /** The sound up to here is lost. */
  z.strictObject({ type: z.literal("skip"), ms: z.number().nonnegative().max(1e9) }),
  /** No more sound for now. */
  z.strictObject({ type: z.literal("stop") }),
]);
export type MeetingClientMessage = z.infer<typeof MeetingClientMessageSchema>;

export type MeetingServerMessage =
  /** Go on with the sound from here. */
  | { type: "ready"; ms: number }
  /** Sound before this is settled and need not be kept. */
  | { type: "heard"; ms: number }
  /** What is being said now. It is not saved until it is certain. */
  | { type: "words"; speaker: string | null; text: string }
  /** Something was saved. Read on. */
  | { type: "changed" }
  | { type: "bot"; state: MeetingBotState }
  | { type: "service"; state: "listening" | "reconnecting" | "failed" }
  /** replaced: another device records now. quiet: nobody spoke for a long time. long: the meeting reached its limit. */
  | { type: "over"; reason: "replaced" | "quiet" | "long" | "ended" };
