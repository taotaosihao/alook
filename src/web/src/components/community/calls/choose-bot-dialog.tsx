"use client"

import { useState } from "react"
import { Check } from "@/components/icons/lucide"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ScrollArea } from "@/components/ui/scroll-area"
import { useT } from "@/lib/i18n"
import { Avatar } from "../community-avatar"

type Helper = { id: string; name: string; image?: string | null }

export function ChooseBotDialog({ bots, chosen, onChoose, onClose }: {
  bots: readonly Helper[]
  chosen: string | null
  onChoose: (bot: Helper) => Promise<void>
  onClose: () => void
}) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  async function pick({ id, name }: Helper) {
    setBusy(true)
    setFailed(false)
    try {
      await onChoose({ id, name })
    } catch {
      setFailed(true)
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent>
        <DialogTitle>{t("call.chooseBot")}</DialogTitle>
        <DialogDescription>{t("call.chooseBotDesc")}</DialogDescription>
        <ScrollArea viewportClassName="max-h-80" contentClassName="flex flex-col gap-1">
          {bots.map((bot) => (
            <button
              key={bot.id}
              type="button"
              className="flex min-h-11 w-full items-center gap-2 rounded-md p-2 text-left text-sm transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-50 aria-pressed:bg-accent aria-pressed:font-medium"
              aria-pressed={bot.id === chosen}
              disabled={busy}
              onClick={() => { void pick(bot) }}
            >
              <Avatar label={bot.name.slice(0, 1)} seed={bot.id} src={bot.image} size={32} ringColor="var(--popover)" />
              <span className="min-w-0 flex-1 truncate">{bot.name}</span>
              {bot.id === chosen && <Check aria-hidden="true" className="size-4 shrink-0" />}
            </button>
          ))}
        </ScrollArea>
        {failed && <p role="alert" className="text-sm text-destructive">{t("call.chooseBotFailed")}</p>}
      </DialogContent>
    </Dialog>
  )
}
