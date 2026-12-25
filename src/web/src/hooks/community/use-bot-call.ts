"use client"

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { CALL_QUICK_MAX_TEXT, type CallTurn } from "@alook/shared/call-quick"
import { useOptionalCommunityDbRegistry } from "@/lib/community-db/projections"
import { streamQuickAnswer } from "@/lib/community/calls/call-quick"
import { createCallSpeech } from "@/lib/community/calls/call-speech"
import { CallSession, type CallState } from "@/lib/community/calls/call-session"
import type { SendAttachment } from "@/lib/community/models/message"
import { ApiError } from "@/lib/errors"
import { useI18n } from "@/lib/i18n"
import { useLatestRef } from "../use-latest-ref"

export type BotCallReply = { id: string; text: string }

const idle: CallState = {
  phase: "connecting", muted: false, waiting: false, seconds: 0, hearing: "", said: "", quick: "", reply: "", error: null, sendFailed: false,
}
const getIdle = () => idle
const subscribeIdle = () => () => {}

export function useBotCall({ botUserId, history, replies, capture, recentFrames, sendMessage }: {
  botUserId: string
  /** The chat before the call, so an instant answer knows what this is about. */
  history: CallTurn[]
  replies: readonly BotCallReply[]
  capture: () => Promise<SendAttachment | null>
  recentFrames: () => string[]
  sendMessage: (content: string, attachments: SendAttachment[] | undefined) => Promise<boolean>
}) {
  const { t, locale } = useI18n()
  const [session, setSession] = useState<CallSession | null>(null)
  const introduced = useRef({ call: false, picture: false, quick: false })
  const account = useOptionalCommunityDbRegistry()?.accountId ?? undefined
  const quickAvailable = useRef(true)

  const send = useLatestRef(async (text: string, quick: string) => {
    const picture = await capture()
    const lines = [`🎙️ ${text}`]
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

  useEffect(() => {
    const call = new CallSession({
      language: locale === "zh" ? "zh-CN" : "en-US",
      codeNotice: t("call.codeNotice"),
      createSpeech: createCallSpeech,
      send: (text, quick) => send.current(text, quick),
      quick: (text, turns, signal) => askQuickly.current(text, turns, signal),
      history: before.current,
    })
    const resume = () => { if (document.visibilityState === "visible") call.resume() }
    document.addEventListener("visibilitychange", resume)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the session owns the microphone for exactly one mount
    setSession(call)
    return () => {
      document.removeEventListener("visibilitychange", resume)
      call.end()
    }
  }, [askQuickly, before, locale, send, t])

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
