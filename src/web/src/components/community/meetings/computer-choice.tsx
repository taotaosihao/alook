"use client"

import { useState } from "react"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { useHoverCapable } from "@/hooks/use-hover-capable"
import { canShareComputer, canSharePicture, chooseFromComputer, inMacApp, wantsFromComputer } from "@/lib/community/meetings/computer"
import { useT } from "@/lib/i18n"

/** What to take from the meeting app besides the microphone, or what to do where that is not possible. Without `onPictureChange` nobody else asks whether everyone agrees. */
export function ComputerChoice({ disabled, onPictureChange }: { disabled?: boolean; onPictureChange?: (on: boolean) => void }) {
  const t = useT()
  const onComputer = useHoverCapable()
  const [sound, setSound] = useState(() => wantsFromComputer("sound"))
  const [picture, setPicture] = useState(() => wantsFromComputer("picture"))
  if (!canShareComputer()) return <p className="text-sm text-muted-foreground">{t(onComputer ? "meetings.computerNot" : "meetings.computerPhone")}</p>
  const soundHint = inMacApp() ? "meetings.computerMacHint" : picture ? "meetings.computerBothHint" : "meetings.computerHint"
  return (
    <div className="grid gap-1">
      <Label className="flex min-h-11 items-center gap-3 font-normal sm:min-h-9">
        <Checkbox checked={sound} disabled={disabled} onCheckedChange={(next) => { chooseFromComputer("sound", next); setSound(next) }} />
        {t("meetings.computer")}
      </Label>
      {sound ? <p className="text-sm text-muted-foreground">{t(soundHint)}</p> : null}
      {canSharePicture() ? <Label className="flex min-h-11 items-center gap-3 font-normal sm:min-h-9">
        <Checkbox checked={picture} disabled={disabled} onCheckedChange={(next) => { chooseFromComputer("picture", next); setPicture(next); onPictureChange?.(next) }} />
        {t("meetings.picture")}
      </Label> : null}
      {picture ? <p className="text-sm text-muted-foreground">{t("meetings.pictureHint")}{onPictureChange ? null : ` ${t("meetings.pictureConsent")}`}</p> : null}
    </div>
  )
}
