import { z } from "zod"
import { PhoneCallTaskSchema, type PhoneCallReport } from "./call-phone"
import { CALL_MEMORY_MAX, CALL_QUICK_MAX_TEXT, CallPictureSchema, CallTurnsSchema } from "./call-quick"

/** Sound in both directions: mono 16-bit little-endian PCM at this rate. */
export const CALL_SAMPLE_RATE = 24_000
export const CALL_MAX_REPLY = 20_000

const CallBotSchema = z.object({ id: z.string().min(1).max(100), name: z.string().min(1).max(200), keeper: z.literal(true).optional() })
/** A bot of the caller, which can get a request by its name. The `keeper` looks after what all of them know about the caller. */
export type CallBot = z.infer<typeof CallBotSchema>
export const CALL_MAX_BOTS = 30

/** What the bot has done since it got a request: nothing, something else, this, or this and then nothing more. Or it cannot be reached. Left out when that is not known. */
const CallStageSchema = z.enum(["waiting", "busy", "begun", "stopped", "away"])
export type CallStage = z.infer<typeof CallStageSchema>

/** Passed on to a bot that has not told the result yet. With `quiet` nobody wants to hear it any more. */
const CallTaskSchema = z.object({ id: z.string().min(1).max(100), text: z.string().min(1).max(CALL_QUICK_MAX_TEXT), bot: z.string().min(1).max(100), seconds: z.number().min(0), quiet: z.literal(true).optional(), stage: CallStageSchema.optional() })
export type CallTask = z.infer<typeof CallTaskSchema>
export const CALL_MAX_TASKS = 20

/** What the API tells the call service before the browser connects. The bot of the call comes first in `bots`. With `phone` the AI speaks to somebody else on the phone, and the sound is as described there. `memory` is what the owner lets calls know about them, and never goes along with `phone`. */
export const CallPreparationSchema = z.object({ botName: z.string().min(1).max(200), bots: z.array(CallBotSchema).max(CALL_MAX_BOTS).optional(), memory: z.string().max(CALL_MEMORY_MAX).optional(), phone: PhoneCallTaskSchema.optional() })
export type CallPreparation = z.infer<typeof CallPreparationSchema>

export const CallClientMessageSchema = z.discriminatedUnion("type", [
  /** With `voices` it will tell when somebody may be speaking on a phone call. With `tasks` it can pass a `task` on to the bot. With `passes` it understands `passed`, and `open` is what the bots still have to do after a lost connection. With `states` it can tell their `progress`, and understands `instead`. `zone` is the caller's time zone, and `watch` what the last session said with `watching`. */
  z.object({ type: z.literal("start"), language: z.enum(["zh-CN", "en-US"]), history: CallTurnsSchema, passes: z.literal(true).optional(), open: z.array(CallTaskSchema).max(CALL_MAX_TASKS).optional(), voices: z.literal(true).optional(), tasks: z.literal(true).optional(), zone: z.string().max(60).optional(), watch: z.string().min(1).max(CALL_QUICK_MAX_TEXT).optional(), states: z.literal(true).optional() }),
  /** Typed instead of spoken. While the AI only listens to a phone call, it is a question of the owner. */
  z.object({ type: z.literal("say"), text: z.string().trim().min(1).max(CALL_QUICK_MAX_TEXT) }),
  /** What a bot answered, and which `tasks` that settles, as many as a page keeps. It counts as heard once `told` comes back with its `id`. */
  z.object({ type: z.literal("reply"), text: z.string().trim().min(1).max(CALL_MAX_REPLY), id: z.string().min(1).max(100).optional(), tasks: z.array(z.string().min(1).max(100)).max(2 * CALL_MAX_TASKS).optional() }),
  /** How far the open tasks are, and which bots cannot be reached now. It replaces what was told before. */
  z.object({ type: z.literal("progress"), tasks: z.array(z.object({ id: z.string().min(1).max(100), stage: CallStageSchema })).max(CALL_MAX_TASKS), away: z.array(z.string().min(1).max(100)).max(CALL_MAX_BOTS) }),
  /** What the caller shows now. A `sharp` one is the same once more, large enough to read what is written there. */
  z.object({ type: z.literal("frame"), picture: CallPictureSchema, sharp: z.literal(true).optional() }),
  z.object({ type: z.literal("blind") }),
  z.object({ type: z.literal("interrupt") }),
  /** How much of a piece of speech was played, and that it was played to its end. */
  z.object({ type: z.literal("played"), id: z.number().int().min(0), ms: z.number().min(0) }),
  z.object({ type: z.literal("spoken"), id: z.number().int().min(0) }),
  /** The owner took over a phone call. The AI stops, and only the report still comes. */
  z.object({ type: z.literal("finish") }),
  /** The owner speaks on the phone for a while. The AI stays on the call and goes on later. */
  z.object({ type: z.literal("pause"), on: z.boolean() }),
  /** What was looked up and may be told, or nothing. */
  z.object({ type: z.literal("found"), text: z.string().max(2_000) }),
  /** Somebody may just have spoken on this side of a phone call: there was a voice, or a sound well above the noise. It is told again while that goes on. */
  z.object({ type: z.literal("voice"), by: z.enum(["other", "owner"]) }),
  /** On the phone, what the AI's voice did when somebody spoke at the same time. Only numbers, to find good limits. */
  z.object({
    type: z.literal("cut_in"), act: z.enum(["softer", "waited", "went_on"]), by: z.enum(["other", "owner"]),
    ms: z.number().min(0), level: z.number().min(0), noise: z.number().min(0), voice: z.number().min(0).max(1),
  }),
])
export type CallClientMessage = z.infer<typeof CallClientMessageSchema>

export type CallServerMessage =
  /** With `duplex` the caller may talk over the bot. `phone` promises that the AI speaks as an assistant on a phone call. Without it an app must not put the AI on one. `listens` promises that it says nothing at all. With `passes` it sends requests as `passed` and wants only their results as `reply`. With `states` it wants to know the `progress`. */
  | { type: "ready"; duplex: boolean; phone?: true; listens?: true; passes?: true; states?: true }
  | { type: "hearing"; text: string }
  /** The caller finished saying something. On a phone call it is the other person, or the owner. `late` when the voice has begun to answer before. */
  | { type: "asked"; text: string; id?: string; owner?: true; late?: true }
  /** The owner wants this looked up, or the `other` person asked for it. The answer goes to the owner first, and comes back as `found`. */
  | { type: "lookup"; text: string; other?: true }
  /** The owner wants their bot to do this. It starts only after they have confirmed it on the phone. */
  | { type: "task"; text: string }
  /** For the owner's eyes only, from an AI that listens. `answer` when the owner has asked for it. */
  | { type: "note"; text: string; answer?: true }
  /** The model cannot look at pictures, so none are needed. */
  | { type: "unseen" }
  | { type: "quick"; text: string }
  /** What the live model has said by itself, once it is over. */
  | { type: "spoke"; text: string }
  /** Post this to the chat. `cut` is how much of the previous instant answer was heard before the caller cut in. */
  | { type: "answered"; text: string; quick: string; cut?: string }
  /** Pass this on to `bot`, without one to the bot of the call. The `task` has the id with which it was `asked`. `words` is what the caller said, when `text` puts it differently. `instead` is the task of another bot that this one takes over, so that one need not do it any more. */
  | { type: "passed"; task: string; bot?: Pick<CallBot, "id" | "name">; text: string; words?: string; quick: string; instead?: string }
  /** The caller begins to hear this reply, or does not want to hear it. */
  | { type: "told"; id: string }
  /** The model keeps looking or listening for this, or for nothing any more. */
  | { type: "watching"; what: string | null }
  /** These results are only shown when they come. */
  | { type: "dropped"; tasks: string[] }
  /** Answered within the call, so nothing is posted to the chat. */
  | { type: "settled"; text: string; quick: string }
  /** Something to say. With `device` the phone reads it, otherwise its sound follows. */
  | { type: "say"; id: number; text: string; device: boolean }
  | { type: "said"; id: number }
  /** Stop playing, or stop after piece `after`. */
  | { type: "clear"; after?: number }
  /** On the phone: wait, but keep what is left, until it is clear what was meant. Then `clear` or `go_on` follows. */
  | { type: "hold" | "go_on" }
  /** On the phone: the AI got no answer for a while. They may not hear it, so the owner is told. */
  | { type: "unheard" }
  /** The session is over. The call goes on in a new one, or without one. On the phone the owner goes on: `owner` is needed, everything is `done`, or it was `finished` from there. */
  | { type: "over"; reason: "idle" | "expired" | "lost" | "owner" | "done" | "finished" }
  /** Follows the end of a phone call. */
  | { type: "report"; report: PhoneCallReport }

const HEADER_BYTES = 4

/** A sound frame to the browser: the piece it belongs to, then PCM. */
export function packCallSound(id: number, sound: Uint8Array): Uint8Array {
  const frame = new Uint8Array(HEADER_BYTES + sound.byteLength)
  new DataView(frame.buffer).setUint32(0, id, true)
  frame.set(sound, HEADER_BYTES)
  return frame
}

export function unpackCallSound(frame: ArrayBuffer): { id: number; sound: ArrayBuffer } {
  return { id: new DataView(frame).getUint32(0, true), sound: frame.slice(HEADER_BYTES) }
}
