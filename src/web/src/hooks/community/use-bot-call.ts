"use client"

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { createCallSpeech } from "@/lib/community/calls/call-speech"
import { CallSession, type CallState } from "@/lib/community/calls/call-session"
import type { SendAttachment } from "@/lib/community/models/message"
import { useI18n } from "@/lib/i18n"
import { useLatestRef } from "../use-latest-ref"

export type BotCallReply = { id: string; text: string }

const idle: CallState = {
  phase: "connecting", muted: false, waiting: false, seconds: 0, hearing: "", said: "", reply: "", error: null, sendFailed: false,
}
const getIdle = () => idle
const subscribeIdle = () => () => {}

export function useBotCall({ replies, capture, sendMessage }: {
  replies: readonly BotCallReply[]
  capture: () => Promise<SendAttachment | null>
  sendMessage: (content: string, attachments: SendAttachment[] | undefined) => Promise<boolean>
}) {
  const { t, locale } = useI18n()
  const [session, setSession] = useState<CallSession | null>(null)
  const introduced = useRef({ call: false, picture: false })

  const send = useLatestRef(async (text: string) => {
    const picture = await capture()
    const lines = [`🎙️ ${text}`]
    if (picture && !introduced.current.picture) lines.push(t("call.pictureNote"))
    if (!introduced.current.call) lines.push(t("call.styleNote"))
    const sent = await sendMessage(lines.join("\n\n"), picture ? [picture] : undefined)
    if (sent) introduced.current = { call: true, picture: introduced.current.picture || picture !== null }
    return sent
  })

  useEffect(() => {
    const call = new CallSession({
      language: locale === "zh" ? "zh-CN" : "en-US",
      codeNotice: t("call.codeNotice"),
      createSpeech: createCallSpeech,
      send: (text) => send.current(text),
    })
    const resume = () => { if (document.visibilityState === "visible") call.resume() }
    document.addEventListener("visibilitychange", resume)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the session owns the microphone for exactly one mount
    setSession(call)
    return () => {
      document.removeEventListener("visibilitychange", resume)
      call.end()
    }
  }, [locale, send, t])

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
