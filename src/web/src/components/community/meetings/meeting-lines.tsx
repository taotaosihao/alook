"use client"

import { useState } from "react"
import type { MeetingLine } from "@alook/shared/community-meeting"
import { Pencil, Play } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { IconButton } from "@/components/ui/icon-button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { pictureUrl, type MeetingLive } from "@/hooks/community/use-meetings"
import { screenPartAt } from "@/lib/community/meetings/screen-recordings"
import { currentDateLocale, useT } from "@/lib/i18n"
import { cn } from "@/lib/utils"

const control = "h-11 sm:h-8"
const clock = (iso: string) => new Date(iso).toLocaleTimeString(currentDateLocale(), { hour: "2-digit", minute: "2-digit" })

export interface LineActions {
  correct: (seq: number, change: { text?: string; speaker?: string }) => Promise<boolean>
  rename: (speaker: string, name: string) => Promise<boolean>
  /** Shows what was on screen at this moment. */
  replay: (atMs: number) => void
}

export function MeetingLines({ id, filmed, lines, live, speakers, botName, nameOfBot, actions }: {
  id: string
  /** Where the parts of the recording on this device start. */
  filmed: readonly number[]
  lines: readonly MeetingLine[]
  live: MeetingLive["words"]
  speakers: Record<string, string>
  botName: string
  nameOfBot: (id: string | null) => string
  actions: LineActions
}) {
  const t = useT()
  const [editing, setEditing] = useState<number | null>(null)
  const [large, setLarge] = useState<number | null>(null)
  const quiet = "size-11 sm:size-6 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100"
  const voices = [...new Set(lines.flatMap(({ speaker }) => speaker === null ? [] : [speaker]))].sort()
  const voice = (speaker: string | null) => speaker === null ? t("meetings.unknownVoice") : speakers[speaker] || t("meetings.voice", { number: speaker })
  if (lines.length === 0 && !live) return <p className="py-6 text-center text-sm text-muted-foreground">{t("meetings.noLines")}</p>
  return (
    <ol className="grid gap-3 text-sm">
      {lines.map((line) => {
        const heading = line.kind === "speech" ? voice(line.speaker) : line.kind === "question" ? t("meetings.you") : line.kind === "answer" ? botName : line.kind === "help" ? t("meetings.asksFor", { from: botName, to: nameOfBot(line.botId) }) : line.kind === "helped" ? nameOfBot(line.botId) : null
        if (line.kind === "gap") return <li key={line.seq} className="text-center text-xs text-muted-foreground">{t("meetings.gap", { seconds: Math.max(1, Math.round(((line.endMs ?? 0) - (line.startMs ?? 0)) / 1_000)) })}</li>
        if (line.kind === "ended") return <li key={line.seq} className="text-center text-xs text-muted-foreground">{t("meetings.endedAt", { time: clock(line.createdAt) })}</li>
        if (line.kind === "confirmed") return <li key={line.seq} className="text-center text-xs wrap-anywhere text-muted-foreground">{t("meetings.youConfirmed", { text: line.text.replace(/^[^：]*：/, "") })}</li>
        if (line.kind === "picture") return (
          <li key={line.seq} className="grid justify-items-start gap-1">
            <time className="text-xs text-muted-foreground" dateTime={line.createdAt}>{clock(line.createdAt)}</time>
            <button type="button" className="rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" aria-expanded={large === line.seq} onClick={() => setLarge(large === line.seq ? null : line.seq)}>
              <img src={pictureUrl(id, line.seq)} alt={t("meetings.shown")} loading="lazy" className={cn("rounded-lg border", large === line.seq ? "w-full" : "h-28 w-auto")} />
            </button>
          </li>
        )
        return (
          <li key={line.seq} className="group grid min-w-0 gap-0.5">
            <div className="flex items-baseline gap-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{heading}</span>
              <time dateTime={line.createdAt}>{clock(line.createdAt)}</time>
              {line.edited ? <span>{t("meetings.corrected")}</span> : null}
              {line.kind === "speech" && editing !== line.seq ? (
                <span className="-my-2 ml-auto flex">
                  {line.startMs !== null && screenPartAt(filmed, line.startMs) !== undefined ? <IconButton variant="ghost" size="icon-xs" className={quiet} tooltip={t("meetings.replay")} onClick={() => actions.replay(line.startMs!)}><Play className="size-3.5" /></IconButton> : null}
                  <IconButton variant="ghost" size="icon-xs" className={quiet} tooltip={t("meetings.correct")} onClick={() => setEditing(line.seq)}><Pencil className="size-3.5" /></IconButton>
                </span>
              ) : null}
            </div>
            {editing === line.seq
              ? <LineEditor line={line} voices={voices} voice={voice} name={line.speaker === null ? "" : speakers[line.speaker] ?? ""} actions={actions} onClose={() => setEditing(null)} />
              : <p className="wrap-anywhere whitespace-pre-wrap select-text">{line.text}</p>}
          </li>
        )
      })}
      {live ? <li className="grid gap-0.5 text-muted-foreground" aria-live="off"><span className="text-xs">{voice(live.speaker)}</span><p className="wrap-anywhere">{live.text}</p></li> : null}
    </ol>
  )
}

function LineEditor({ line, voices, voice, name, actions, onClose }: { line: MeetingLine; voices: string[]; voice: (speaker: string | null) => string; name: string; actions: LineActions; onClose: () => void }) {
  const t = useT()
  const [text, setText] = useState(line.text)
  const [speaker, setSpeaker] = useState(line.speaker)
  const [called, setCalled] = useState(name)
  const [busy, setBusy] = useState(false)
  const fresh = String(Math.max(0, ...voices.map(Number).filter(Number.isFinite)) + 1)
  const options = [...voices, fresh].map((value) => ({ value, label: value === fresh ? t("meetings.newVoice") : voice(value) }))
  return (
    <form className="grid gap-2 rounded-lg border p-2" onSubmit={async (event) => {
      event.preventDefault()
      if (busy || !text.trim()) return
      setBusy(true)
      const change = { ...(text.trim() === line.text ? {} : { text: text.trim() }), ...(speaker === line.speaker || speaker === null ? {} : { speaker }) }
      const saved = (Object.keys(change).length === 0 || await actions.correct(line.seq, change))
        && (speaker === null || (speaker === line.speaker && called.trim() === name) || !called.trim() || await actions.rename(speaker, called.trim()))
      setBusy(false)
      if (saved) onClose()
    }}>
      <Textarea aria-label={t("meetings.correctText")} className="min-h-16" value={text} maxLength={4_000} disabled={busy} onChange={(event) => setText(event.target.value)} />
      <div className="flex flex-wrap gap-2">
        <Select items={options} value={speaker} onValueChange={(next: string | null) => { setSpeaker(next); setCalled("") }} disabled={busy}>
          <SelectTrigger className="min-w-32 flex-1 data-[size=default]:h-11 sm:data-[size=default]:h-8" aria-label={t("meetings.whoSpoke")}><SelectValue placeholder={t("meetings.unknownVoice")} /></SelectTrigger>
          <SelectContent>{options.map(({ value, label }) => <SelectItem className="min-h-11 sm:min-h-8" key={value} value={value}>{label}</SelectItem>)}</SelectContent>
        </Select>
        <Input className={`${control} min-w-32 flex-1`} aria-label={t("meetings.voiceName")} placeholder={t("meetings.voiceName")} value={called} maxLength={40} disabled={busy || speaker === null} onChange={(event) => setCalled(event.target.value)} />
      </div>
      <div className="flex justify-end gap-1">
        <Button className={control} type="button" variant="ghost" disabled={busy} onClick={onClose}>{t("todos.cancel")}</Button>
        <Button className={control} type="submit" disabled={busy || !text.trim()}>{t("todos.saveChanges")}</Button>
      </div>
    </form>
  )
}
