"use client"

import { useState } from "react"
import { currentMeetingNotes, MAX_MEETING_NOTE, MEETING_NOTE_KINDS, type MeetingNote, type MeetingNoteKind } from "@alook/shared/community-meeting"
import { Check } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { useT } from "@/lib/i18n"
import { cn } from "@/lib/utils"

type Current = ReturnType<typeof currentMeetingNotes>[number]
const control = "h-11 px-2.5 sm:h-7"
const headings = { ask: "meetings.ask", proposal: "meetings.proposal", checking: "meetings.checking", finding: "meetings.finding", said: "meetings.said", todo: "meetings.todo", dropped: "meetings.dropped" } as const satisfies Record<MeetingNoteKind, string>
/** Only these are something the owner decides or gives away. */
const forDecision: readonly MeetingNoteKind[] = ["proposal", "todo"]

export interface NoteActions {
  /** False when the note had changed meanwhile. */
  confirm: (note: MeetingNote, text?: string) => Promise<boolean>
  handOff: (note: MeetingNote) => Promise<boolean>
}

export function MeetingNotes({ notes, actions }: { notes: readonly MeetingNote[]; actions: NoteActions }) {
  const t = useT()
  const current = currentMeetingNotes(notes)
  if (current.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">{t("meetings.noNotes")}</p>
  return (
    <div className="grid gap-5">
      {MEETING_NOTE_KINDS.map((kind) => {
        const items = current.filter((note) => note.kind === kind).reverse()
        return items.length === 0 ? null : (
          <section key={kind} aria-label={t(headings[kind])} className="grid gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">{t(headings[kind])}</h3>
            <ul className="grid gap-2">
              {items.map((note) => <NoteItem key={note.key} note={note} earlier={notes.filter(({ key, version }) => key === note.key && version < note.version)} actions={actions} />)}
            </ul>
          </section>
        )
      })}
    </div>
  )
}

function NoteItem({ note, earlier, actions }: { note: Current; earlier: MeetingNote[]; actions: NoteActions }) {
  const t = useT()
  const [draft, setDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [showEarlier, setShowEarlier] = useState(false)
  const act = async (action: () => Promise<boolean>) => {
    if (busy) return
    setBusy(true)
    try { if (await action()) setDraft(null) } finally { setBusy(false) }
  }
  const decided = note.confirmedAt !== null
  return (
    <li className={cn("grid min-w-0 gap-2 rounded-lg border px-3 py-2.5", note.kind === "ask" && "border-primary/40 bg-primary/5")}>
      {draft === null ? <p className="text-sm wrap-anywhere whitespace-pre-wrap select-text">{note.text}</p> : (
        <Textarea aria-label={t("meetings.rewrite")} className="min-h-20" value={draft} maxLength={MAX_MEETING_NOTE} disabled={busy} onChange={(event) => setDraft(event.target.value)} />
      )}
      {note.basis.length > 0 ? (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer py-1">{t("meetings.basis", { count: note.basis.length })}</summary>
          <ul className="grid gap-1 pt-1 select-text">
            {note.basis.map(({ where, quote }) => <li key={`${where}${quote}`} className="wrap-anywhere"><span className="font-mono">{where}</span>{quote ? <span className="block border-l-2 pl-2">{quote}</span> : null}</li>)}
          </ul>
        </details>
      ) : null}
      {!decided && note.confirmed ? <p className="text-xs text-destructive">{t("meetings.conflict", { text: note.confirmed.text })}</p> : null}
      {showEarlier ? <ul className="grid gap-1 border-l-2 pl-2 text-xs text-muted-foreground select-text">{earlier.map((old) => <li key={old.version} className="wrap-anywhere">{old.text}</li>)}</ul> : null}
      {decided || earlier.length > 0 || forDecision.includes(note.kind) ? (
        <div className="flex flex-wrap items-center gap-1">
          {decided ? <span className="flex items-center gap-1 pr-1 text-xs text-muted-foreground"><Check className="size-3.5" aria-hidden="true" />{t("meetings.confirmed")}</span> : null}
          {draft !== null ? <>
            <Button size="sm" className={control} disabled={busy || !draft.trim()} onClick={() => act(() => actions.confirm(note, draft.trim()))}>{t("meetings.confirmText")}</Button>
            <Button size="sm" className={control} variant="ghost" disabled={busy} onClick={() => setDraft(null)}>{t("todos.cancel")}</Button>
          </> : <>
            {forDecision.includes(note.kind) ? <>
              {decided ? null : <Button size="sm" className={control} variant="outline" disabled={busy} onClick={() => act(() => actions.confirm(note))}>{t("meetings.confirm")}</Button>}
              <Button size="sm" className={control} variant="ghost" disabled={busy} onClick={() => setDraft(note.text)}>{t("meetings.rewrite")}</Button>
              <Button size="sm" className={control} variant="ghost" disabled={busy} onClick={() => act(() => actions.handOff(note))}>{t("meetings.handOff")}</Button>
            </> : null}
            {earlier.length > 0 ? <Button size="sm" className={control} variant="ghost" aria-expanded={showEarlier} onClick={() => setShowEarlier(!showEarlier)}>{t("meetings.earlier", { count: earlier.length })}</Button> : null}
          </>}
        </div>
      ) : null}
    </li>
  )
}
