"use client"

import { useState } from "react"
import { Check } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ScrollArea } from "@/components/ui/scroll-area"
import { useT } from "@/lib/i18n"

type Helper = { id: string; name: string }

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
        <ScrollArea className="max-h-80" contentClassName="flex flex-col gap-1">
          {bots.map((bot) => (
            <Button key={bot.id} variant={bot.id === chosen ? "secondary" : "ghost"} className="min-h-11 justify-between sm:min-h-9" aria-pressed={bot.id === chosen} disabled={busy} onClick={() => { void pick(bot) }}>
              <span className="truncate">{bot.name}</span>
              {bot.id === chosen && <Check aria-hidden="true" />}
            </Button>
          ))}
        </ScrollArea>
        {failed && <p role="alert" className="text-sm text-destructive">{t("call.chooseBotFailed")}</p>}
      </DialogContent>
    </Dialog>
  )
}
