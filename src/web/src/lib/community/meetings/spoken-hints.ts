import { currentMeetingNotes, type MeetingLine, type MeetingNote } from "@alook/shared/community-meeting"
import { inMacApp } from "./computer"

/** Only the Mac app leaves its own voice out of what it hears. In a browser the hints would end up in the meeting's record. */
export const canSpeakHints = () => inMacApp() && "speechSynthesis" in window

/** Reads out what is worth asking now and the answers to the owner's questions, once, from the moment it is switched on. */
export class SpokenHints {
  private known: Set<string> | null = null

  constructor(private readonly language: string) {}

  update(notes: readonly MeetingNote[], lines: readonly MeetingLine[]) {
    const all = [
      ...lines.filter(({ kind }) => kind === "answer").map(({ seq, text }) => [`answer ${seq}`, text] as const),
      ...currentMeetingNotes(notes).filter(({ kind }) => kind === "ask").map(({ key, version, text }) => [`ask ${key} ${version}`, text] as const),
    ]
    const fresh = this.known ? all.filter(([name]) => !this.known!.has(name)) : []
    this.known = new Set([...this.known ?? [], ...all.map(([name]) => name)])
    for (const [, text] of fresh) {
      const words = new SpeechSynthesisUtterance(text)
      words.lang = this.language
      speechSynthesis.speak(words)
    }
  }

  stop() { speechSynthesis.cancel() }
}
