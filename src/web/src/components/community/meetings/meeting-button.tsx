"use client"

import { useState } from "react"
import { AudioLines } from "lucide-react"
import { IconButton } from "@/components/ui/icon-button"
import { useMeetingBots, useMeetingSetup } from "@/hooks/community/use-meetings"
import { useT } from "@/lib/i18n"
import { overlayLoad } from "@/lib/overlay-load"
import { createPreloadableLazy } from "@/lib/preloadable-lazy"

const Start = createPreloadableLazy(() => import("./start-meeting").then((module) => module.StartMeeting)).Component

/** Only there for bots that can take part, and once a transcription service is set up. */
export function MeetingButton({ botId, name }: { botId: string; name: string }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const capable = useMeetingBots().some((bot) => bot.id === botId)
  const setup = useMeetingSetup(capable)
  if (!capable || !setup.data?.transcribers.length) return null
  const close = () => setOpen(false)
  return <>
    <IconButton variant="ghost" size="icon-sm" className="size-11 sm:size-7" tooltip={t("meetings.startTitle")} onClick={() => setOpen(true)}><AudioLines className="size-4" /></IconButton>
    {open ? <Start loadControl={overlayLoad(close)} bot={{ id: botId, name }} onClose={close} /> : null}
  </>
}
