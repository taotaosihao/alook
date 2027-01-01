"use client"

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { CALL_MAX_TASKS } from "@alook/shared/call-live"
import { CALL_QUICK_MAX_TEXT, type CallTurn } from "@alook/shared/call-quick"
import { useOptionalCommunityDbRegistry } from "@/lib/community-db/projections"
import { streamQuickAnswer } from "@/lib/community/calls/call-quick"
import { postCallRecord } from "@/lib/community/calls/call-record"
import { createCallSpeech } from "@/lib/community/calls/call-speech"
import { openCallAudio } from "@/lib/community/calls/call-audio"
import { openCallConnection } from "@/lib/community/calls/call-connection"
import { findResults, type BotStates, type CallChat } from "@/lib/community/calls/call-results"
import { CallSession, initialCallState, type PassedTask } from "@/lib/community/calls/call-session"
import { LiveCall, type CallRequest } from "@/lib/community/calls/live-call"
import type { SendAttachment } from "@/lib/community/models/message"
import { ApiError } from "@/lib/errors"
import { useI18n } from "@/lib/i18n"
import { useLatestRef } from "../use-latest-ref"
import { useOwnBotStates } from "./use-bot-clones"

export type BotCallReply = { id: string; text: string }

const getIdle = () => initialCallState
function keepLast(all: Map<string, unknown>) {
  for (const old of [...all.keys()].slice(0, -CALL_MAX_TASKS)) all.delete(old)
}
/** Not set up on this server, not this person's bot, or signed out: asking again changes nothing. */
const isFinal = (error: unknown) => error instanceof ApiError && [401, 404, 501].includes(error.status)
const subscribeIdle = () => () => {}
/** A bot that writes no more for this long is done, unless it is still working. */
const SETTLED_MS = 3_000

/** What the bots found out, for the talk to tell. */
function useCallResults(tasks: readonly PassedTask[] | null, chats: readonly CallChat[], bots: BotStates | null, needsChat: string) {
  const now = chats.map(({ bot, messages, working }) => `${bot} ${messages.at(-1)?.id} ${working} ${bots?.get(bot)?.working}`).join()
  const [settled, setSettled] = useState("")
  // Also when all is done, because a bot may add something.
  const waits = Boolean(tasks?.length)
  useEffect(() => {
    if (!waits) return
    const timer = setTimeout(() => setSettled(now), SETTLED_MS)
    return () => clearTimeout(timer)
  }, [now, waits])
  const isSettled = settled === now
  return { isSettled, results: useMemo(() => tasks && findResults(tasks, chats, isSettled, needsChat), [chats, isSettled, needsChat, tasks]) }
}

export function useBotCall({ botUserId, botName, history, replies, chats, waitingForCamera, capture, recentFrames, view, subscribeView, sendMessage }: {
  botUserId: string
  botName: string
  /** The chat before the call, so an instant answer knows what this is about. */
  history: CallTurn[]
  replies: readonly BotCallReply[]
  /** The chats with all bots that got something to do. */
  chats: readonly CallChat[]
  waitingForCamera: boolean
  capture: () => Promise<SendAttachment | null>
  recentFrames: () => string[]
  /** The latest picture that differs from the one before. Null without a camera or screen. */
  view: () => string | null
  subscribeView: (listener: (picture: string | null, sharp?: boolean) => void) => () => void
  sendMessage: (bot: string, content: string, attachments: SendAttachment[] | undefined) => Promise<{ id: string; seq: number } | null>
}) {
  const { t, locale } = useI18n()
  const [session, setSession] = useState<CallSession | LiveCall | null>(null)
  /** What each bot was told already about messages from a call. */
  const introduced = useRef(new Map<string, { picture: boolean; quick: boolean }>())
  const account = useOptionalCommunityDbRegistry()?.accountId ?? undefined
  const quickAvailable = useRef(true)

  /** The view at the moment of each request that is still being thought about. */
  const looked = useRef(new Map<string, Promise<SendAttachment | null>>())
  /** The view that went to a bot, in case another one has to take over. */
  const shown = useRef(new Map<string, File | null>())

  const send = useLatestRef(async ({ id = "", instead, bot, text, words, quick, cut, before, task }: CallRequest) => {
    const to = bot ?? botUserId
    // A picture taken now would show something else than what was asked about.
    const again = instead && shown.current.get(instead.id)
    const pending = again ? { file: again } : looked.current.get(id) ?? (id ? null : capture())
    looked.current.delete(id)
    const picture = await pending
    if (task) keepLast(shown.current.set(id, picture?.file ?? null))
    const known = introduced.current.get(to)
    const lines = [`🎙️ ${text}`]
    if (instead) lines.push(t("call.insteadNote", { name: instead.name }))
    if (words && words !== text) lines.push(t("call.wordsNote", { words }))
    if (before) lines.push(t("call.beforeNote", { said: before.map(({ role, text: said }) => t(role === "user" ? "call.beforeMe" : "call.beforeAlook", { said: said.replace(/\s+/g, " ") })).join(" / ") }))
    if (task) {
      if (quick) lines.push(t("call.saidNote", { said: quick.replace(/\s+/g, " ") }))
    } else {
      if (cut !== undefined) lines.push(t(cut ? "call.cutNote" : "call.cutAllNote", { heard: cut }))
      if (quick) lines.push(`> ⚡ ${quick.replace(/\s+/g, " ")}`)
      if (quick && !known?.quick) lines.push(t("call.quickNote"))
    }
    if (picture && !known?.picture) lines.push(t("call.pictureNote"))
    if (task) lines.push(t(known ? "call.taskNote" : "call.firstTaskNote"))
    else if (!known) lines.push(t("call.styleNote"))
    const sent = await sendMessage(to, lines.join("\n\n"), picture ? [picture] : undefined)
    if (sent) introduced.current.set(to, { picture: known?.picture || picture !== null, quick: known?.quick || (!task && quick !== "") })
    return sent
  })

  const askQuickly = useLatestRef(async function* (text: string, turns: CallTurn[], signal: AbortSignal) {
    if (!quickAvailable.current) return
    try {
      yield* streamQuickAnswer({
        botUserId, text: text.slice(0, CALL_QUICK_MAX_TEXT), history: turns, pictures: recentFrames(),
      }, signal, { authenticationAccount: account })
    } catch (error) {
      // Not set up on this server, or not this person's bot: the bot answers alone from here on.
      if (error instanceof ApiError && (error.status === 501 || error.status === 404)) quickAvailable.current = false
      throw error
    }
  })
  const sendLatest = useLatestRef(sendMessage)
  const before = useLatestRef(history)
  const look = useLatestRef((id = "") => {
    keepLast(looked.current.set(id, capture()))
  })
  const allReplies = useLatestRef(replies)
  const name = useLatestRef(botName)
  const seen = useLatestRef(view)

  useEffect(() => {
    if (waitingForCamera) return
    const language = locale === "zh" ? "zh-CN" as const : "en-US" as const
    let ended = false
    let call: CallSession | LiveCall
    const live: LiveCall = call = new LiveCall({
      language,
      bot: { id: botUserId, name: name.current },
      notSent: t("call.sendFailed"),
      history: before.current,
      connect: (signal) => openCallConnection(botUserId, { authenticationAccount: account }, signal),
      isFinal,
      openAudio: openCallAudio,
      createSpeech: createCallSpeech,
      look: (id) => { look.current(id) },
      view: () => seen.current(),
      send: (request) => send.current(request),
      takeBack: ({ bot, text }, by) => { void sendLatest.current(bot.id, t("call.takenBack", { text, name: by }), undefined) },
      record: (turns, nonce) => postCallRecord({ botUserId, language, turns, nonce }, { authenticationAccount: account }),
      onUnavailable: (soFar) => {
        if (ended) return
        call = new CallSession({
          ...soFar,
          heardReplies: [...soFar.heardReplies, ...allReplies.current.flatMap(({ id }) => soFar.unheard.includes(id) ? [] : [id])],
          language,
          codeNotice: t("call.codeNotice"),
          createSpeech: createCallSpeech,
          send: async (text, quick) => await send.current({ bot: null, text, quick, task: false }) !== null,
          quick: (text, turns, signal) => askQuickly.current(text, turns, signal),
        })
        setSession(call)
      },
    })
    const unsubscribeView = subscribeView((picture, sharp) => {
      if (picture === null) for (const id of looked.current.keys()) looked.current.set(id, Promise.resolve(null))
      live.showView(picture, sharp)
    })
    const onVisibility = () => {
      if (document.visibilityState === "visible") call.resume()
      // The page may close without another chance.
      else void live.saveRecord()
    }
    document.addEventListener("visibilitychange", onVisibility)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the session owns the microphone for exactly one mount
    setSession(live)
    return () => {
      ended = true
      unsubscribeView()
      document.removeEventListener("visibilitychange", onVisibility)
      call.end()
    }
  }, [account, allReplies, askQuickly, before, botUserId, locale, look, name, seen, send, sendLatest, subscribeView, t, waitingForCamera])

  useEffect(() => {
    let lock: WakeLockSentinel | undefined
    let released = false
    void navigator.wakeLock?.request("screen").then((next) => {
      if (released) void next.release()
      else lock = next
    }).catch(() => undefined)
    return () => { released = true; void lock?.release() }
  }, [])

  const state = useSyncExternalStore(session?.subscribe ?? subscribeIdle, session?.getState ?? getIdle, getIdle)
  const bots = useOwnBotStates()
  const { results, isSettled } = useCallResults(state.tasks, chats, bots, t("call.needsChat"))
  const connected = state.phase !== "connecting"
  useEffect(() => {
    // Which of the two counts is known once the call is there.
    if (results) session?.receive(results)
    else if (connected) session?.receive(replies)
    if (session instanceof LiveCall) session.follow(chats, bots, isSettled)
  }, [bots, chats, connected, isSettled, replies, results, session])
  return {
    state,
    isAway: bots?.get(botUserId)?.online === false,
    setMuted: useCallback((muted: boolean) => session?.setMuted(muted), [session]),
    interrupt: useCallback(() => session?.interrupt(), [session]),
    say: useCallback((text: string) => session?.say(text), [session]),
    retryListening: useCallback(() => session?.retryListening(), [session]),
  }
}
