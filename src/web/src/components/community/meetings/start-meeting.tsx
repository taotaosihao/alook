"use client"

import { useId, useRef, useState } from "react"
import type { MeetingTranscriberInfo } from "@alook/shared/community-meeting"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useMeetingActions, useMeetingSetup, useMeetingStore } from "@/hooks/community/use-meetings"
import { wantsFromComputer } from "@/lib/community/meetings/computer"
import { isAbortError } from "@/lib/errors"
import { useT, type MessageKey } from "@/lib/i18n"
import { useLocale } from "@/lib/i18n/locale-context"
import { ComputerChoice } from "./computer-choice"
import { problemOf } from "./meeting-title"

const control = "h-11 sm:h-9"
const placeKey = (botId: string) => `alook:meeting-project:${botId}`
function lastPlace(botId: string): string {
  try { return localStorage.getItem(placeKey(botId)) ?? "" } catch { return "" }
}
function keepPlace(botId: string, place: string) {
  try { localStorage.setItem(placeKey(botId), place) } catch { /* It is only typed again. */ }
}

/** Asks once per meeting, names every service that gets the sound, and then starts at once. */
export function StartMeeting({ bot, onClose }: { bot: { id: string; name: string }; onClose: () => void }) {
  const t = useT()
  const locale = useLocale()
  const id = useId()
  const setup = useMeetingSetup(true)
  const { recording } = useMeetingStore()
  const { start } = useMeetingActions()
  const [title, setTitle] = useState("")
  const [projectPath, setProjectPath] = useState(() => lastPlace(bot.id))
  const [picked, setPicked] = useState<string | null>(null)
  const [consent, setConsent] = useState(false)
  const [picture, setPicture] = useState(() => wantsFromComputer("picture"))
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState<MessageKey | null>(null)
  const attempt = useRef<{ input: string; key: string } | null>(null)
  const services = setup.data?.transcribers ?? []
  const service = services.find((one) => one.id === picked) ?? services[0]
  const nameOf = ({ model, host }: MeetingTranscriberInfo) => model ? `${model} · ${host}` : host
  const elsewhere = recording !== null && recording.phase !== "stopped"

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose() }}>
      <DialogContent showCloseButton={false}>
        <form className="grid min-w-0 gap-4" onSubmit={async (event) => {
          event.preventDefault()
          if (!consent || !service || pending || elsewhere) return
          setPending(true)
          setFailed(null)
          const input = { botId: bot.id, title: title.trim(), projectPath: projectPath.trim(), language: locale, transcriberId: service.id, consent: true as const }
          const text = JSON.stringify(input)
          if (attempt.current?.input !== text) attempt.current = { input: text, key: crypto.randomUUID() }
          try {
            await start(input, attempt.current.key)
            keepPlace(bot.id, input.projectPath)
            onClose()
          } catch (error) {
            if (!isAbortError(error)) setFailed(problemOf(error, "meetings.startError"))
          } finally {
            setPending(false)
          }
        }}>
          <DialogHeader>
            <DialogTitle>{t("meetings.startTitle")}</DialogTitle>
            <DialogDescription>{t("meetings.startDesc", { name: bot.name })}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-title`}>{t("meetings.name")}</Label>
            <Input id={`${id}-title`} className={control} value={title} maxLength={100} disabled={pending} placeholder={t("meetings.nameHint")} onChange={(event) => setTitle(event.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-place`}>{t("meetings.project")}</Label>
            <Input id={`${id}-place`} className={control} value={projectPath} maxLength={1_000} disabled={pending} spellCheck={false} autoCapitalize="off" placeholder={t("meetings.projectHint")} onChange={(event) => setProjectPath(event.target.value)} />
          </div>
          {/* Agreeing to be heard is not agreeing to be seen. */}
          <ComputerChoice disabled={pending} onPictureChange={(on) => { setPicture(on); setConsent(false) }} />
          {services.length > 1 && service ? (
            <div className="grid gap-2">
              <Label id={`${id}-service`}>{t("meetings.service")}</Label>
              <Select items={services.map((one) => ({ value: one.id, label: nameOf(one) }))} value={service.id} onValueChange={setPicked} disabled={pending}>
                <SelectTrigger className="w-full data-[size=default]:h-11 sm:data-[size=default]:h-9" aria-labelledby={`${id}-service`}><SelectValue /></SelectTrigger>
                <SelectContent>{services.map((one) => <SelectItem className="min-h-11 sm:min-h-9" key={one.id} value={one.id}>{nameOf(one)}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          ) : null}
          {service ? (
            <div className="grid gap-1 rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">
              <p>{t("meetings.soundTo", { service: nameOf(service) })}</p>
              <p>{t("meetings.textTo", { name: bot.name })}</p>
              {service.speakers ? null : <p>{t("meetings.noSpeakers")}</p>}
            </div>
          ) : null}
          <Label className="flex min-h-11 items-center gap-3 font-normal sm:min-h-9">
            <Checkbox checked={consent} disabled={pending} onCheckedChange={setConsent} />
            {t(picture ? "meetings.consentPicture" : "meetings.consent")}
          </Label>
          {elsewhere ? <p role="alert" className="text-sm text-destructive">{t("meetings.elsewhere")}</p> : null}
          {failed || setup.isError ? <p role="alert" className="text-sm text-destructive">{t(failed ?? "meetings.startError")}</p> : null}
          <DialogFooter>
            <Button className={control} type="button" variant="ghost" disabled={pending} onClick={onClose}>{t("todos.cancel")}</Button>
            <Button className={control} type="submit" disabled={!consent || !service || pending || elsewhere}>{t(pending ? "meetings.starting" : "meetings.start")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
