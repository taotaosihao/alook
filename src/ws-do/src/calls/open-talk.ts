import { createLogger } from "@alook/shared"
import type { PhoneCallTask } from "@alook/shared/call-phone"
import { decideReply, getDecisionModel, getQuickModel, getSearch, judgePhoneWords, solveQuestion, streamQuickAnswer, type CallModelEnv } from "@alook/shared/call-model"
import { openEars } from "./ears"
import { openLiveTalk } from "./live-talk"
import { openMiniCPMTalk, type ModelBest } from "./minicpm-talk"
import { openPhoneTalk, type PhoneTalk } from "./phone-talk"
import { openPhoneWatch } from "./phone-watch"
import { createMouth, type MouthConfig } from "./mouth"
import type { CallTalk, TalkOptions } from "./talk"
import { TalkFlow } from "./talk-flow"

const log = createLogger({ service: "calls" })

const MAX_MODEL_CALLS_PER_MINUTE = 60

export type CallEnv = CallModelEnv & {
  CALL_EARS_API_KEY?: string
  CALL_EARS_URL?: string
  CALL_EARS_MODEL?: string
  CALL_VOICE_API_KEY?: string
  CALL_VOICE_ID?: string
  CALL_VOICE_URL?: string
  CALL_VOICE_MODEL?: string
  CALL_LIVE_MODELBEST_API_KEY?: string
  CALL_LIVE_MODELBEST_URL?: string
  CALL_LIVE_API_KEY?: string
  CALL_LIVE_URL?: string
  CALL_LIVE_MODEL?: string
  CALL_LIVE_VOICE?: string
}

function getModelBest(env: CallEnv): ModelBest | null {
  const key = env.CALL_LIVE_MODELBEST_API_KEY
  return key ? { url: env.CALL_LIVE_MODELBEST_URL || "wss://api.modelbest.cn/v1/realtime", key } : null
}

export function canHoldCalls(env: CallEnv): boolean {
  return Boolean(env.CALL_LIVE_MODELBEST_API_KEY || env.CALL_EARS_API_KEY || env.CALL_LIVE_API_KEY)
}

/** Needs a model that hears and speaks at once, and one that thinks. */
export function canHoldPhoneCalls(env: CallEnv): boolean {
  return Boolean(env.CALL_LIVE_MODELBEST_API_KEY && getQuickModel(env))
}

/** Whoever pays for the quick model is safe from a talk that runs wild. */
function modelLimit(): () => boolean {
  let recent: number[] = []
  return () => {
    const now = Date.now()
    recent = recent.filter((at) => now - at < 60_000)
    return recent.push(now) <= MAX_MODEL_CALLS_PER_MINUTE
  }
}

export async function openPhone(env: CallEnv, task: PhoneCallTask, call: Omit<Parameters<typeof openPhoneTalk>[3], "mayAsk" | "judge">, signal?: AbortSignal): Promise<PhoneTalk> {
  const model = getQuickModel(env)
  const service = getModelBest(env)
  if (!service || !model) throw new Error("Phone calls are not set up")
  if (task.listen) return openPhoneWatch(service, model, task, { ...call, mayAsk: modelLimit() }, signal)
  const decision = getDecisionModel(env)
  const mayJudge = modelLimit()
  return openPhoneTalk(service, model, task, {
    ...call,
    mayAsk: modelLimit(),
    judge: decision && ((request, stop) => mayJudge() ? judgePhoneWords(decision, request, stop) : Promise.resolve(null)),
  }, signal)
}

function getMouth(env: CallEnv): MouthConfig | null {
  if (!env.CALL_VOICE_API_KEY || !env.CALL_VOICE_ID) return null
  return {
    url: env.CALL_VOICE_URL || "wss://api.cartesia.ai/tts/websocket",
    key: env.CALL_VOICE_API_KEY,
    model: env.CALL_VOICE_MODEL || "sonic-3.6",
    voice: env.CALL_VOICE_ID,
  }
}

type CallOptions = Omit<TalkOptions, "quick" | "decide">

/** The live model when there is one, otherwise hearing, thinking and speaking in separate steps. */
export async function openTalk(env: CallEnv, botName: string, call: CallOptions, signal?: AbortSignal): Promise<{ talk: CallTalk; duplex: boolean; passes?: true; states?: true }> {
  const model = getQuickModel(env)
  const mayAsk = modelLimit()

  const service = getModelBest(env)
  if (service) {
    const search = getSearch(env)
    const talk = await openMiniCPMTalk(service, botName, {
      ...call,
      searches: Boolean(search),
      solve: model && ((question, stop, onSearch) => mayAsk() ? solveQuestion(model, { ...question, memory: call.memory, zone: call.zone }, stop, search, onSearch) : Promise.resolve({ act: "pass" })),
    }, signal)
    return { talk, duplex: true, ...(call.passes ? { passes: true as const, ...(call.states ? { states: true as const } : {}) } : {}) }
  }

  const options: TalkOptions = {
    ...call,
    quick: model && ((text, history, pictures, signal) => mayAsk() ? streamQuickAnswer(model, botName, { text, history, pictures, memory: call.memory }, signal) : Promise.resolve(null)),
    decide: (request) => model && mayAsk() ? decideReply(model, request) : Promise.resolve("ADD"),
  }

  if (env.CALL_LIVE_API_KEY) {
    try {
      const talk = await openLiveTalk({
        url: env.CALL_LIVE_URL || "wss://api.openai.com/v1/live/sessions",
        key: env.CALL_LIVE_API_KEY,
        model: env.CALL_LIVE_MODEL || "gpt-live-1.2",
        voice: env.CALL_LIVE_VOICE,
      }, botName, options)
      return { talk, duplex: true }
    } catch (error) {
      log.warn("call_live_failed", { error: String(error) })
      if (!env.CALL_EARS_API_KEY) throw error
    }
  }

  const mouth = getMouth(env)
  const voice = mouth && createMouth(mouth, call.language, {
    sound: (id, sound) => { if (flow.addSound(id, sound.byteLength)) call.sendSound(id, sound) },
    made: (id) => { flow.soundMade(id) },
    failed: (ids) => {
      log.warn("call_voice_failed", { pieces: ids.length })
      flow.voiceFailed(ids)
    },
  })
  const flow: TalkFlow = new TalkFlow({ ...options, voice })
  try {
    const ears = await openEars({
      url: env.CALL_EARS_URL || "wss://api.deepgram.com/v2/listen",
      key: env.CALL_EARS_API_KEY ?? "",
      model: env.CALL_EARS_MODEL || "flux-general-multi-v1.5",
    }, call.language, {
      heard: (text) => { flow.heard(text) },
      probablyDone: (text) => { flow.probablyDone(text) },
      goesOn: () => { flow.goesOn() },
      done: (text) => { flow.done(text) },
    }, call.onLost)
    return {
      talk: {
        hear: ears.hear,
        receive: (message) => { flow.receive(message) },
        close: () => {
          ears.close()
          flow.close()
          voice?.close()
        },
      },
      duplex: flow.duplex,
    }
  } catch (error) {
    voice?.close()
    throw error
  }
}
