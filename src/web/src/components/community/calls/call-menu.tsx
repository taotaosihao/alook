"use client"

import { useState, type ReactElement } from "react"
import { AudioLines, Phone, PhoneForwarded, Video } from "lucide-react"
import { toast } from "sonner"
import { Bot } from "@/components/icons/lucide"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { useBots } from "@/hooks/community/use-bots"
import { useDefaultBot } from "@/hooks/community/use-default-bot"
import { useDms } from "@/hooks/community/use-dms"
import { useMeetingBots, useMeetingSetup } from "@/hooks/community/use-meetings"
import { useMeetingMayListen, useStartCall } from "@/hooks/community/use-open-call"
import { openCallChat } from "@/lib/community/calls/call-connection"
import { callStore, type CallMode } from "@/lib/community/calls/call-store"
import type { DM } from "@/lib/community/models/people"
import { usePhoneTools } from "@/lib/community/phone-tools"
import { useT } from "@/lib/i18n"
import { overlayLoad } from "@/lib/overlay-load"
import { createPreloadableLazy } from "@/lib/preloadable-lazy"
import { useOpenPhoneTool } from "../machines/tools-menu"

const Meeting = createPreloadableLazy(() => import("../meetings/start-meeting").then((module) => module.StartMeeting)).Component
const ChooseBot = createPreloadableLazy(() => import("./choose-bot-dialog").then((module) => module.ChooseBotDialog)).Component

type Wish = CallMode | "meeting"
type Helper = { id: string; name: string }

const item = "min-h-11 sm:min-h-8"

function Explained({ title, detail }: { title: string; detail: string }) {
  return <span className="flex min-w-0 flex-col"><span>{title}</span>{" "}<span className="text-xs text-muted-foreground">{detail}</span></span>
}

function MenuItems({ bot, loading, onWish, onChoose }: { bot: Helper | null; loading: boolean; onWish: (wish: Wish) => void; onChoose?: () => void }) {
  const t = useT()
  const onPhone = usePhoneTools()
  const openPhone = useOpenPhoneTool()
  const capable = useMeetingBots().some(({ id }) => id === bot?.id)
  const listens = Boolean(useMeetingSetup(capable).data?.transcribers.length)
  return <>
    <DropdownMenuGroup>
      <DropdownMenuLabel>{t("call.withAlook")}</DropdownMenuLabel>
      <DropdownMenuItem className={item} disabled={loading} onClick={() => onWish("voice")}><Phone aria-hidden="true" />{t("call.voice")}</DropdownMenuItem>
      <DropdownMenuItem className={item} disabled={loading} onClick={() => onWish("video")}><Video aria-hidden="true" />{t("call.video")}</DropdownMenuItem>
    </DropdownMenuGroup>
    <DropdownMenuSeparator />
    <DropdownMenuGroup>
      <DropdownMenuLabel>{t("call.withOthers")}</DropdownMenuLabel>
      {/* The reason why it cannot be used here stays readable. */}
      <DropdownMenuItem className="min-h-11 data-disabled:text-muted-foreground data-disabled:opacity-100" disabled={!onPhone} onClick={() => openPhone("call")}>
        <PhoneForwarded aria-hidden="true" /><Explained title={t("call.helper")} detail={t(onPhone ? "call.helperDesc" : "call.helperOnPhone")} />
      </DropdownMenuItem>
      {listens && <DropdownMenuItem className="min-h-11" onClick={() => onWish("meeting")}><AudioLines aria-hidden="true" /><Explained title={t("meetings.startTitle")} detail={t("meetings.startShort")} /></DropdownMenuItem>}
    </DropdownMenuGroup>
    {onChoose && <>
      <DropdownMenuSeparator />
      <DropdownMenuItem className={item} onClick={onChoose}><Bot aria-hidden="true" /><span className="shrink-0">{t("call.defaultBot")}</span>{" "}<span className="ml-auto truncate text-muted-foreground">{bot?.name ?? t("call.noDefaultBot")}</span></DropdownMenuItem>
    </>}
  </>
}

/** Everything Alook does with sound, in one place. In the chat with a bot it is for that bot, elsewhere for the default bot. */
export function CallMenu({ dm, trigger, align = "end" }: { dm?: DM; trigger: ReactElement; align?: "start" | "end" }) {
  const t = useT()
  const start = useStartCall()
  const mayListen = useMeetingMayListen()
  const [opened, setOpened] = useState(false)
  const { bots, isPending: botsPending } = useBots({ enabled: !dm && opened })
  const { botId, isPending, choose } = useDefaultBot(!dm && opened)
  const { dms } = useDms(!dm && opened)
  const [meeting, setMeeting] = useState<Helper | null>(null)
  /** Asked before the first call, which then goes on, or to change it. */
  const [choosing, setChoosing] = useState<{ wish?: Wish } | null>(null)
  const bot = dm ? { id: dm.userId, name: dm.name } : bots.find(({ id }) => id === botId) ?? (bots.length === 1 ? bots[0]! : null)

  async function go(wish: Wish, helper: Helper) {
    if (wish === "meeting") {
      if (mayListen()) setMeeting(helper)
      return
    }
    const { host } = callStore
    try {
      const known = dm ?? dms.find(({ userId, kind }) => userId === helper.id && kind !== "group_dm")
      const id = known?.id ?? await openCallChat(helper.id)
      // Somebody else may have signed in meanwhile.
      if (callStore.host !== host) return
      start({ mode: wish, dm: known ?? { id, userId: helper.id, name: helper.name, discriminator: "", avatar: helper.name, avatarVersion: 0, status: "online", preview: "", peerKind: "bot" } })
    } catch {
      toast.error(t("call.noChat"))
    }
  }

  const close = () => setMeeting(null)
  const stopChoosing = () => setChoosing(null)
  return <>
    <DropdownMenu onOpenChange={(open) => { if (open) setOpened(true) }}>
      <DropdownMenuTrigger render={trigger} />
      <DropdownMenuContent align={align} className="w-64">
        <MenuItems bot={bot} loading={!dm && (botsPending || isPending)} onWish={(wish) => { if (bot) void go(wish, bot); else setChoosing({ wish }) }} onChoose={dm || bots.length < 2 ? undefined : () => setChoosing({})} />
      </DropdownMenuContent>
    </DropdownMenu>
    {meeting && <Meeting loadControl={overlayLoad(close)} bot={meeting} onClose={close} />}
    {choosing && <ChooseBot loadControl={overlayLoad(stopChoosing)} bots={bots} chosen={botId} onClose={stopChoosing} onChoose={async (helper) => {
      await choose(helper.id)
      stopChoosing()
      if (choosing.wish) await go(choosing.wish, helper)
    }} />}
  </>
}
