"use client"

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type UIEvent } from "react"
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query"
import { meetingRuntime, type MeetingBotState, type MeetingDetail, type MeetingLine, type MeetingLinePage, type MeetingNote, type MeetingPage, type MeetingSetup } from "@alook/shared/community-meeting"
import type { MeetingServerMessage } from "@alook/shared/community-meeting-live"
import { apiFetch } from "@/lib/api/client"
import { openComputer, stopSharing, type ComputerShare } from "@/lib/community/meetings/computer"
import { meetingStore } from "@/lib/community/meetings/meeting-store"
import { forgetScreen, partStarts, readPart, recordedMeetings } from "@/lib/community/meetings/screen-recordings"
import { SpokenHints } from "@/lib/community/meetings/spoken-hints"
import { ApiError } from "@/lib/errors"
import { liveSocketUrl } from "@/lib/live-socket"
import { useCommunityMutationOrigin, useCommunityOnlineAccount } from "./community-origin"
import { useBots } from "./use-bots"
import { useMeetingMayListen } from "./use-open-call"

const root = "/api/community/meetings"
const pathOf = (id: string) => `${root}/${encodeURIComponent(id)}`
export const pictureUrl = (id: string, seq: number) => `${pathOf(id)}/pictures/${seq}`

export const useMeetingStore = () => useSyncExternalStore(meetingStore.subscribe, meetingStore.read, meetingStore.readOnServer)

/** For the one place that lives as long as the account is signed in: another account may be next, so nothing of this one stays. */
export function useMeetingHost() {
  useEffect(() => meetingStore.leave, [])
  return useMeetingStore()
}

/** Keeps the newest words in view, unless the reader went back to earlier ones. */
export function useFollowEnd(newest: string) {
  const list = useRef<HTMLDivElement>(null)
  const reading = useRef(false)
  useLayoutEffect(() => {
    if (list.current && !reading.current) list.current.scrollTop = list.current.scrollHeight
  }, [newest])
  const onScroll = ({ currentTarget: { scrollHeight, scrollTop, clientHeight } }: UIEvent<HTMLDivElement>) => { reading.current = scrollHeight - scrollTop - clientHeight > 80 }
  return { ref: list, onScroll }
}

/** Requests in the name of the account that is signed in now. */
function useMeetingApi() {
  const origin = useCommunityMutationOrigin()
  const client = useQueryClient()
  const account = origin.registry?.accountId
  return useMemo(() => {
    const key = ["meetings", account] as const
    const fetchFor = <T,>(path: string, init: { method?: string; body?: unknown; key?: string; signal?: AbortSignal } = {}) => origin.runForAccount((options) => apiFetch<T>(path, {
      ...options,
      method: init.method,
      headers: init.key ? { "Idempotency-Key": init.key } : init.body instanceof Blob ? { "Content-Type": init.body.type } : undefined,
      body: init.body === undefined || init.body instanceof Blob ? init.body : JSON.stringify(init.body),
      signal: init.signal && options.signal ? AbortSignal.any([init.signal, options.signal]) : options.signal,
    }))
    return {
      key,
      account,
      fetch: fetchFor,
      refresh: (id?: string) => client.invalidateQueries({ queryKey: id ? [...key, "one", id] : key }),
      /** The address of the live connection of one meeting. */
      connect: async (id: string) => {
        const { key: ticket } = await fetchFor<{ key: string }>(`${pathOf(id)}/connect`, { method: "POST", body: {} })
        return liveSocketUrl("meeting", { id, key: ticket })
      },
    }
  }, [account, client, origin])
}

export function useMeetingSetup(enabled: boolean) {
  const api = useMeetingApi()
  const online = useCommunityOnlineAccount()
  return useQuery({ queryKey: [...api.key, "setup"], enabled: enabled && online, retry: false, staleTime: 5 * 60_000, queryFn: ({ signal }) => api.fetch<MeetingSetup>(`${root}/setup`, { signal }) })
}

/** The owner's bots that can take part. */
export function useMeetingBots(enabled = true) {
  const { bots } = useBots({ enabled })
  return useMemo(() => bots.filter((bot) => bot.isActive && bot.machineId && meetingRuntime(bot.runtime)), [bots])
}

/** A meeting may have been deleted from another device. Its recording here goes too. */
async function forgetDeleted(owner: string, look: (id: string) => Promise<unknown>) {
  for (const id of await recordedMeetings(owner)) {
    await look(id).catch((error: unknown) => error instanceof ApiError && error.status === 404 ? forgetScreen(id) : undefined)
  }
}

export function useMeetingList() {
  const api = useMeetingApi()
  const online = useCommunityOnlineAccount()
  return useInfiniteQuery({
    queryKey: [...api.key, "list"], enabled: online, retry: false, initialPageParam: null as string | null,
    getNextPageParam: (page: MeetingPage) => page.nextCursor ?? undefined,
    queryFn: ({ pageParam, signal }) => {
      if (!pageParam && api.account) void forgetDeleted(api.account, (id) => api.fetch(pathOf(id))).catch(() => undefined)
      return api.fetch<MeetingPage>(pageParam ? `${root}?${new URLSearchParams({ cursor: pageParam })}` : root, { signal })
    },
  })
}

export type StartMeetingInput = { botId: string; title: string; projectPath: string; language: string; transcriberId?: string; consent: true }

export function useMeetingActions() {
  const api = useMeetingApi()
  const mayListen = useMeetingMayListen()
  return useMemo(() => {
    const change = async <T,>(id: string, path: string, init: { method: string; body?: unknown; key?: string }) => {
      // A refusal mostly means that something is newer than what is on screen.
      try { return await api.fetch<T>(`${pathOf(id)}${path}`, init) } finally { await api.refresh(id) }
    }
    const listen = (meeting: { id: string; title: string }, computer: ComputerShare) => {
      // A call may have begun while the browser or the server was asked.
      if (!mayListen()) {
        stopSharing(computer)
        return
      }
      meetingStore.record(meeting.id, meeting.title, () => api.connect(meeting.id), computer, api.account ? {
        owner: api.account,
        onStill: (still, atMs) => api.fetch(`${pathOf(meeting.id)}/pictures?at=${Math.round(atMs)}`, { method: "POST", body: still }).then(() => true, () => false),
      } : undefined)
    }
    return {
      record: async (meeting: { id: string; title: string }) => { listen(meeting, await openComputer()) },
      async start(input: StartMeetingInput, key: string) {
        // The browser asks only right after the click, so this comes first.
        const computer = await openComputer()
        const { meeting } = await api.fetch<{ meeting: MeetingDetail }>(root, { method: "POST", body: input, key }).catch((error: unknown) => {
          stopSharing(computer)
          throw error
        })
        void api.refresh()
        listen(meeting, computer)
        meetingStore.open(meeting.id)
      },
      update: (id: string, body: { ended?: true; botId?: string; speakers?: Record<string, string> }) => change(id, "", { method: "PATCH", body }),
      async end(id: string) {
        if (meetingStore.read().recording?.meetingId === id) meetingStore.stop()
        await change(id, "", { method: "PATCH", body: { ended: true } })
        void api.refresh()
      },
      ask: (id: string, text: string, key: string) => change(id, "/questions", { method: "POST", body: { text }, key }),
      correct: (id: string, seq: number, body: { text?: string; speaker?: string }) => change(id, `/lines/${seq}`, { method: "PATCH", body }),
      confirm: (id: string, note: { key: string; version: number }, text?: string) => change(id, `/notes/${encodeURIComponent(note.key)}/confirm`, { method: "POST", body: { version: note.version, ...(text === undefined ? {} : { text }) } }),
      handOff: (id: string, note: { key: string; version: number }) => change<{ message: { channelId: string; seq: number } }>(id, `/notes/${encodeURIComponent(note.key)}/hand-off`, { method: "POST", body: { version: note.version } }),
      async remove(id: string) {
        if (meetingStore.read().recording?.meetingId === id) meetingStore.stop()
        await api.fetch(pathOf(id), { method: "DELETE" })
        await forgetScreen(id).catch(() => undefined)
        meetingStore.open(null)
        await api.refresh()
      },
    }
  }, [api, mayListen])
}

export interface MeetingLive {
  words: { speaker: string | null; text: string } | null
  bot: MeetingBotState | null
  service: "listening" | "reconnecting" | "failed" | null
}
const silent: MeetingLive = { words: null, bot: null, service: null }

/** One meeting, kept current while it is on screen. */
export function useMeeting(id: string) {
  const api = useMeetingApi()
  const client = useQueryClient()
  const online = useCommunityOnlineAccount()
  const [live, setLive] = useState(silent)
  const one = useMemo(() => [...api.key, "one", id] as const, [api.key, id])
  const detail = useQuery({ queryKey: [...one, "detail"], enabled: online, retry: false, queryFn: async ({ signal }) => (await api.fetch<{ meeting: MeetingDetail }>(pathOf(id), { signal })).meeting })
  const lines = useQuery({
    queryKey: [...one, "lines"], enabled: online, retry: false,
    queryFn: async ({ signal, queryKey }) => {
      // Only what changed since the last time comes over the network.
      const known = new Map((client.getQueryData<MeetingLine[]>(queryKey) ?? []).map((line) => [line.seq, line]))
      for (let after = Math.max(0, ...[...known.values()].map(({ rev }) => rev)), more = true; more;) {
        const page = await api.fetch<MeetingLinePage>(`${pathOf(id)}/lines?after=${after}`, { signal })
        for (const line of page.lines) { known.set(line.seq, line); after = line.rev }
        more = page.more
      }
      return [...known.values()].sort((a, b) => a.seq - b.seq)
    },
  })

  useEffect(() => {
    if (!online) return
    let socket: WebSocket | null = null
    let over = false
    let failures = 0
    let retry: ReturnType<typeof setTimeout> | undefined
    const again = () => {
      if (over) return
      setLive(silent)
      retry = setTimeout(() => { void open() }, Math.min(1_000 * 2 ** failures, 30_000))
      failures += 1
    }
    const open = async () => {
      let next: WebSocket
      try { next = new WebSocket(await api.connect(id)) } catch { again(); return }
      if (over) { next.close(); return }
      socket = next
      next.addEventListener("open", () => {
        failures = 0
        void client.invalidateQueries({ queryKey: one })
      })
      next.addEventListener("close", again)
      next.addEventListener("message", ({ data }: MessageEvent<string>) => {
        const message = JSON.parse(data) as MeetingServerMessage
        if (message.type === "words") setLive((now) => ({ ...now, words: message }))
        else if (message.type === "bot") setLive((now) => ({ ...now, bot: message.state }))
        else if (message.type === "service") setLive((now) => ({ ...now, service: message.state }))
        else if (message.type === "changed") {
          setLive((now) => ({ ...now, words: null }))
          void client.invalidateQueries({ queryKey: one }, { cancelRefetch: true })
        }
      })
    }
    void open()
    return () => {
      over = true
      clearTimeout(retry)
      socket?.close()
      setLive(silent)
    }
  }, [api, client, id, one, online])

  return { detail, lines, live }
}

/** Where the parts of the recording on this device start. There is nothing to play while it is still being made. */
export function useScreenParts(id: string, recording: boolean) {
  const { key } = useMeetingApi()
  return useQuery({ queryKey: [...key, "screen", id], enabled: !recording, retry: false, networkMode: "always", gcTime: 0, queryFn: () => partStarts(id) }).data ?? noParts
}
const noParts: number[] = []

/** The address of one part, for as long as it is on screen. */
export function useScreenPart(id: string, startMs: number): string | null {
  const [shown, setShown] = useState<{ startMs: number; url: string } | null>(null)
  useEffect(() => {
    let url: string | null = null
    let over = false
    void readPart(id, startMs).then((part) => {
      if (over || !part) return
      url = URL.createObjectURL(part.video)
      setShown({ startMs, url })
    }, () => undefined)
    return () => {
      over = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [id, startMs])
  return shown?.startMs === startMs ? shown.url : null
}

/** Reads out what is new from now on, until it goes away. */
export function useSpokenHints(notes: readonly MeetingNote[] | undefined, lines: readonly MeetingLine[] | undefined, language: string) {
  const voice = useRef<SpokenHints | null>(null)
  useEffect(() => {
    const hints = new SpokenHints(language)
    voice.current = hints
    return () => { hints.stop() }
  }, [language])
  useEffect(() => { if (notes && lines) voice.current?.update(notes, lines) }, [language, lines, notes])
}
