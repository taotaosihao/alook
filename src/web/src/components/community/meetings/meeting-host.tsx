"use client"

import { useMeeting, useMeetingHost, useMeetingStore, useSpokenHints } from "@/hooks/community/use-meetings"
import { meetingStore } from "@/lib/community/meetings/meeting-store"
import { useT } from "@/lib/i18n"
import { useLocale } from "@/lib/i18n/locale-context"
import { overlayLoad } from "@/lib/overlay-load"
import { createPreloadableLazy } from "@/lib/preloadable-lazy"

const Panel = createPreloadableLazy(() => import("./meeting-panel").then((module) => module.MeetingPanel)).Component

/** Goes on while the meeting is not on screen. */
function MeetingVoice({ id }: { id: string }) {
  const { detail, lines } = useMeeting(id)
  useSpokenHints(detail.data?.notes, lines.data, useLocale())
  return null
}

/** Lives beside the pages, so a meeting goes on while the user looks at something else. */
export function MeetingHost() {
  const { recording, aloud } = useMeetingHost()
  return <>
    {recording && aloud ? <MeetingVoice key={recording.meetingId} id={recording.meetingId} /> : null}
    <MeetingView />
  </>
}

function MeetingView() {
  const t = useT()
  const { openId, recording } = useMeetingStore()
  if (openId) return <Panel key={openId} id={openId} loadControl={overlayLoad(() => meetingStore.open(null))} />
  if (!recording || (recording.phase === "stopped" && !recording.reason)) return null
  return (
    <button type="button" className="fixed top-[calc(var(--app-safe-area-top)+3.5rem)] left-1/2 z-40 flex h-11 -translate-x-1/2 items-center gap-2 rounded-full border bg-background px-4 text-sm shadow-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:h-9" onClick={() => meetingStore.open(recording.meetingId)}>
      <span className="size-2 rounded-full bg-destructive" aria-hidden="true" />
      {t(recording.phase === "stopped" ? "meetings.pillStopped" : recording.phase === "reconnecting" ? "meetings.stateReconnecting" : recording.phase === "silenced" ? "meetings.stateSilenced" : "meetings.stateRecording")}
    </button>
  )
}
