"use client"

import { useRef, useState } from "react"
import { toast } from "sonner"
import type { MeetingBotState } from "@alook/shared/community-meeting"
import { ArrowUp } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { IconButton } from "@/components/ui/icon-button"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useBots } from "@/hooks/community/use-bots"
import { useFollowEnd, useMeeting, useMeetingActions, useMeetingBots, useMeetingStore, useScreenParts } from "@/hooks/community/use-meetings"
import type { RecorderStop } from "@/lib/community/meetings/meeting-recorder"
import { meetingStore } from "@/lib/community/meetings/meeting-store"
import { canSpeakHints } from "@/lib/community/meetings/spoken-hints"
import { isAbortError } from "@/lib/errors"
import { useMeetingMayListen } from "@/hooks/community/use-open-call"
import { useT } from "@/lib/i18n"
import { cn } from "@/lib/utils"
import { MeetingLines } from "./meeting-lines"
import { MeetingNotes } from "./meeting-notes"
import { ComputerChoice } from "./computer-choice"
import { MeetingReplay } from "./meeting-replay"
import { meetingTitle, problemOf } from "./meeting-title"

const control = "h-11 sm:h-8"
const botTexts = { away: "meetings.botAway", unsupported: "meetings.botUnsupported", outdated: "meetings.botOutdated", no_project: "meetings.botNoProject", failed: "meetings.botFailed" } as const satisfies Record<Exclude<MeetingBotState, "listening">, string>
const stopTexts = { denied: "meetings.stopDenied", unavailable: "meetings.stopUnavailable", unshared: "meetings.stopUnshared", replaced: "meetings.stopReplaced", quiet: "meetings.stopQuiet", long: "meetings.stopLong", ended: "meetings.stopEnded" } as const satisfies Record<RecorderStop, string>

/** Everything about one meeting. Closing it changes nothing about the recording. */
export function MeetingPanel({ id }: { id: string }) {
  const t = useT()
  const { detail, lines, live } = useMeeting(id)
  const actions = useMeetingActions()
  const mayListen = useMeetingMayListen()
  const { recording, aloud } = useMeetingStore()
  const { bots } = useBots()
  const capable = useMeetingBots()
  const [tab, setTab] = useState<"notes" | "lines">("notes")
  const [question, setQuestion] = useState("")
  const [asking, setAsking] = useState(false)
  const [sure, setSure] = useState<"end" | "remove" | null>(null)
  const [busy, setBusy] = useState(false)
  const [replay, setReplay] = useState<number | null>(null)
  const attempt = useRef<{ text: string; key: string } | null>(null)
  const meeting = detail.data
  const own = recording?.meetingId === id ? recording : null
  const here = own !== null && own.phase !== "stopped"
  // Its sound would be heard as part of the meeting.
  const filmed = useScreenParts(id, recording !== null && recording.phase !== "stopped")
  const nameOf = (botId: string | null) => bots.find((bot) => bot.id === botId)?.name ?? t("meetings.someBot")
  const count = lines.data?.length ?? 0

  const spoken = useFollowEnd(`${count} ${live.words?.text ?? ""} ${tab}`)

  const act = async (action: () => Promise<unknown>, done?: string): Promise<boolean> => {
    try {
      await action()
      if (done) toast.success(done)
      return true
    } catch (error) {
      if (!isAbortError(error)) toast.error(t(problemOf(error, "meetings.actionError")))
      return false
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) meetingStore.open(null) }}>
      <DialogContent data-testid="meeting-panel" className="flex h-full max-h-full w-full max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 sm:h-[calc(100%-4rem)] sm:max-h-180 sm:w-[calc(100%-4rem)] sm:max-w-5xl sm:rounded-xl">
        <header className="grid gap-2 border-b px-4 pt-4 pb-3">
          <DialogTitle className="truncate pr-10">{meeting ? meetingTitle(meeting, t) : t("meetings.title")}</DialogTitle>
          <DialogDescription className="sr-only">{t("meetings.panelDesc")}</DialogDescription>
          {meeting ? (
            <div className="flex flex-wrap items-center gap-2">
              <span role="status" className="flex items-center gap-2 text-sm">
                {meeting.state === "recording" ? <span className={cn("size-2 rounded-full bg-destructive", here && own.phase === "recording" && "animate-pulse")} aria-hidden="true" /> : null}
                {meeting.state === "ended" ? t("meetings.stateEnded") : own?.phase === "starting" ? t("meetings.stateStarting") : own?.phase === "reconnecting" ? t("meetings.stateReconnecting") : own?.phase === "silenced" ? t("meetings.stateSilenced") : meeting.state === "recording" ? t(!here ? "meetings.stateElsewhere" : own.computer ? "meetings.stateBoth" : "meetings.stateRecording") : t("meetings.statePaused")}
              </span>
              {here && own.picture ? <span className="text-sm text-muted-foreground">{t("meetings.statePicture")}</span> : null}
              {meeting.state === "ended" ? (
                <Button className={cn(control, "ml-auto text-destructive")} variant="ghost" onClick={() => setSure("remove")}>{t("notes.delete")}</Button>
              ) : <div className="ml-auto flex gap-2">
                {here && canSpeakHints() ? <Tooltip><TooltipTrigger render={<Button className={control} variant={aloud ? "outline" : "ghost"} aria-pressed={aloud} onClick={() => meetingStore.readAloud(!aloud)} />}>{t("meetings.aloud")}</TooltipTrigger><TooltipContent>{t("meetings.aloudHint")}</TooltipContent></Tooltip> : null}
                {here
                  ? <Button className={control} variant="outline" onClick={meetingStore.stop}>{t("meetings.pause")}</Button>
                  : <Button className={control} variant="outline" disabled={recording !== null && recording.phase !== "stopped"} onClick={() => { if (mayListen()) void act(() => actions.record({ id, title: meetingTitle(meeting, t) })) }}>{t("meetings.resume")}</Button>}
                <Button className={control} onClick={() => setSure("end")}>{t("meetings.end")}</Button>
              </div>}
            </div>
          ) : null}
          {own?.phase === "stopped" && own.reason && meeting?.state !== "ended" ? <p role="alert" className="text-sm text-destructive">{t(stopTexts[own.reason])}</p> : null}
          {meeting?.state === "paused" && !here ? <ComputerChoice /> : null}
          {live.service === "reconnecting" || live.service === "failed" ? <p role="alert" className="text-sm text-destructive">{t(live.service === "failed" ? "meetings.serviceFailed" : "meetings.serviceReconnecting")}</p> : null}
          {meeting ? (
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span role={live.bot && live.bot !== "listening" ? "alert" : undefined}>{live.bot && live.bot !== "listening" ? t(botTexts[live.bot], { name: nameOf(meeting.botId) }) : t("meetings.botListens", { name: nameOf(meeting.botId) })}</span>
              {capable.length > 1 || !capable.some((bot) => bot.id === meeting.botId) ? (
                <Select items={capable.map((bot) => ({ value: bot.id, label: bot.name }))} value={null} onValueChange={(botId: string | null) => { if (botId && botId !== meeting.botId) void act(() => actions.update(id, { botId })) }}>
                  <SelectTrigger className="border-0 px-2 shadow-none data-[size=default]:h-11 sm:data-[size=default]:h-7" aria-label={t("meetings.switchBot")}><SelectValue placeholder={t("meetings.switchBot")} /></SelectTrigger>
                  <SelectContent>{capable.filter((bot) => bot.id !== meeting.botId).map((bot) => <SelectItem className="min-h-11 sm:min-h-9" key={bot.id} value={bot.id}>{bot.name}</SelectItem>)}</SelectContent>
                </Select>
              ) : null}
            </div>
          ) : null}
          <div role="group" aria-label={t("meetings.viewAria")} className="flex gap-0.5 rounded-lg bg-muted p-0.5 sm:hidden">
            {(["notes", "lines"] as const).map((value) => <Button key={value} className="h-10 flex-1" variant={tab === value ? "outline" : "ghost"} aria-pressed={tab === value} onClick={() => setTab(value)}>{t(value === "notes" ? "notes.title" : "meetings.lines")}</Button>)}
          </div>
        </header>
        {detail.isError ? (
          <div className="flex items-center gap-2 p-4 text-sm text-destructive"><p role="alert">{t("meetings.loadError")}</p><Button className={control} variant="outline" onClick={() => { void detail.refetch(); void lines.refetch() }}>{t("todos.retry")}</Button></div>
        ) : !meeting ? <div className="grid gap-3 p-4"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div> : (
          <div className="grid min-h-0 flex-1 sm:grid-cols-2 sm:divide-x">
            <section aria-label={t("notes.title")} className={cn("min-h-0", tab !== "notes" && "max-sm:hidden")}>
              <ScrollArea className="h-full" viewportClassName="overscroll-contain" contentClassName="p-4">
                <MeetingNotes notes={meeting.notes} actions={{
                  confirm: (note, text) => act(() => actions.confirm(id, note, text)),
                  handOff: (note) => act(() => actions.handOff(id, note), t("meetings.handedOff", { name: nameOf(meeting.botId) })),
                }} />
              </ScrollArea>
            </section>
            <section aria-label={t("meetings.lines")} className={cn("flex min-h-0 flex-col", tab !== "lines" && "max-sm:hidden")}>
              {replay !== null && filmed.length > 0 ? <MeetingReplay key={replay} id={id} starts={filmed} atMs={replay} onClose={() => setReplay(null)} /> : null}
              <ScrollArea className="min-h-0 flex-1" viewportClassName="overscroll-contain" viewportRef={spoken.ref} viewportProps={{ onScroll: spoken.onScroll }} contentClassName="p-4">
                <MeetingLines id={id} filmed={filmed} lines={lines.data ?? []} live={live.words} speakers={meeting.speakers} botName={nameOf(meeting.botId)} nameOfBot={nameOf} actions={{
                  correct: (seq, change) => act(() => actions.correct(id, seq, change)),
                  replay: setReplay,
                  rename: (speaker, name) => act(() => actions.update(id, { speakers: { ...meeting.speakers, [speaker]: name } })),
                }} />
              </ScrollArea>
            </section>
          </div>
        )}
        {meeting ? (
          <form className="flex gap-2 border-t px-4 py-3" onSubmit={async (event) => {
            event.preventDefault()
            const text = question.trim()
            if (!text || asking) return
            if (attempt.current?.text !== text) attempt.current = { text, key: crypto.randomUUID() }
            const { key } = attempt.current
            setAsking(true)
            if (await act(() => actions.ask(id, text, key))) { setQuestion(""); setTab("lines"); attempt.current = null }
            setAsking(false)
          }}>
            <Input className="h-11 min-w-0 flex-1 sm:h-9" aria-label={t("meetings.question")} placeholder={t("meetings.questionHint", { name: nameOf(meeting.botId) })} value={question} maxLength={2_000} onChange={(event) => setQuestion(event.target.value)} />
            <IconButton type="submit" className="size-11 sm:size-9" tooltip={t("meetings.send")} disabled={!question.trim() || asking}><ArrowUp className="size-4" /></IconButton>
          </form>
        ) : null}
        <ConfirmDialog
          open={sure !== null}
          onOpenChange={(open) => { if (!open && !busy) setSure(null) }}
          title={t(sure === "remove" ? "meetings.removeTitle" : "meetings.endTitle")}
          description={t(sure === "remove" ? "meetings.removeDesc" : "meetings.endDesc")}
          confirmLabel={t(sure === "remove" ? "notes.delete" : "meetings.end")}
          confirmVariant={sure === "remove" ? "destructive" : "default"}
          loading={busy}
          onConfirm={async () => {
            setBusy(true)
            if (await act(() => sure === "remove" ? actions.remove(id) : actions.end(id))) setSure(null)
            setBusy(false)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}
