"use client"

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { CALL_QUICK_MAX_TEXT, type CallTurn } from "@alook/shared/call-quick"
import { useOptionalCommunityDbRegistry } from "@/lib/community-db/projections"
import { streamQuickAnswer } from "@/lib/community/calls/call-quick"
import { postCallRecord } from "@/lib/community/calls/call-record"
import { createCallSpeech } from "@/lib/community/calls/call-speech"
import { openCallAudio } from "@/lib/community/calls/call-audio"
import { openCallConnection } from "@/lib/community/calls/call-connection"
import { CallSession, initialCallState } from "@/lib/community/calls/call-session"
import { LiveCall } from "@/lib/community/calls/live-call"
import type { SendAttachment } from "@/lib/community/models/message"
import { ApiError } from "@/lib/errors"
import { useI18n } from "@/lib/i18n"
import { useLatestRef } from "../use-latest-ref"

export type BotCallReply = { id: string; text: string }

const getIdle = () => initialCallState
/** Not set up on this server, not this person's bot, or signed out: asking again changes nothing. */
const isFinal = (error: unknown) => error instanceof ApiError && [401, 404, 501].includes(error.status)
const subscribeIdle = () => () => {}

export function useBotCall({ botUserId, history, replies, waitingForCamera, capture, recentFrames, view, subscribeView, sendMessage }: {
  botUserId: string
  /** The chat before the call, so an instant answer knows what this is about. */
  history: CallTurn[]
  replies: readonly BotCallReply[]
  waitingForCamera: boolean
  capture: () => Promise<SendAttachment | null>
  recentFrames: () => string[]
  /** The latest picture that differs from the one before. Null without a camera or screen. */
  view: () => string | null
  subscribeView: (listener: (picture: string | null) => void) => () => void
  sendMessage: (content: string, attachments: SendAttachment[] | undefined) => Promise<boolean>
}) {
  const { t, locale } = useI18n()
  const [session, setSession] = useState<CallSession | LiveCall | null>(null)
  const introduced = useRef({ call: false, picture: false, quick: false })
  const account = useOptionalCommunityDbRegistry()?.accountId ?? undefined
  const quickAvailable = useRef(true)

  const looked = useRef<Promise<SendAttachment | null> | null>(null)

  const send = useLatestRef(async (text: string, quick: string, cut?: string) => {
    const pending = looked.current ?? capture()
    looked.current = null
    const picture = await pending
    const lines = [`🎙️ ${text}`]
    if (cut !== undefined) lines.push(t(cut ? "call.cutNote" : "call.cutAllNote", { heard: cut }))
    if (quick) lines.push(`> ⚡ ${quick.replace(/\s+/g, " ")}`)
    if (quick && !introduced.current.quick) lines.push(t("call.quickNote"))
    if (picture && !introduced.current.picture) lines.push(t("call.pictureNote"))
    if (!introduced.current.call) lines.push(t("call.styleNote"))
    const sent = await sendMessage(lines.join("\n\n"), picture ? [picture] : undefined)
    if (sent) introduced.current = {
      call: true, picture: introduced.current.picture || picture !== null, quick: introduced.current.quick || quick !== "",
    }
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
  const before = useLatestRef(history)
  const look = useLatestRef(() => { looked.current = capture() })
  const seen = useLatestRef(view)

  useEffect(() => {
    if (waitingForCamera) return
    const language = locale === "zh" ? "zh-CN" as const : "en-US" as const
    let ended = false
    let call: CallSession | LiveCall
    const live: LiveCall = call = new LiveCall({
      language,
      history: before.current,
      connect: (signal) => openCallConnection(botUserId, { authenticationAccount: account }, signal),
      isFinal,
      openAudio: openCallAudio,
      createSpeech: createCallSpeech,
      look: () => { look.current() },
      view: () => seen.current(),
      send: (text, quick, cut) => send.current(text, quick, cut),
      record: (turns, nonce) => postCallRecord({ botUserId, language, turns, nonce }, { authenticationAccount: account }),
      onUnavailable: (soFar) => {
        if (ended) return
        call = new CallSession({
          ...soFar,
          language,
          codeNotice: t("call.codeNotice"),
          createSpeech: createCallSpeech,
          send: (text, quick) => send.current(text, quick),
          quick: (text, turns, signal) => askQuickly.current(text, turns, signal),
        })
        setSession(call)
      },
    })
    const unsubscribeView = subscribeView((picture) => {
      if (picture === null && looked.current) looked.current = Promise.resolve(null)
      live.showView(picture)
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
  }, [account, askQuickly, before, botUserId, locale, look, seen, send, subscribeView, t, waitingForCamera])

  useEffect(() => { session?.receive(replies) }, [replies, session])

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
  return {
    state,
    setMuted: useCallback((muted: boolean) => session?.setMuted(muted), [session]),
    interrupt: useCallback(() => session?.interrupt(), [session]),
    say: useCallback((text: string) => session?.say(text), [session]),
    retryListening: useCallback(() => session?.retryListening(), [session]),
  }
}
