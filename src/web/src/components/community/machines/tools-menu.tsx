"use client"

import { useState, type ReactNode } from "react"
import type { LucideIcon } from "lucide-react"
import { toast } from "sonner"
import {
  Activity, Bookmark, CalendarDays, ChevronDown, ChevronRight, CircleCheck, Folder,
  MessageSquare, Monitor, MonitorDot, Play, RefreshCw, Settings, Shield, Smartphone, Terminal,
} from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { useCommunityRouter } from "@/contexts/community/module-route"
import { toolHref } from "@/lib/community/navigation/machine-tools"
import { openPhoneTool, type PhoneTool } from "@/lib/community/phone-tools"
import { CommunityNavigationLink } from "../shell/community-navigation-link"

function launch(tool: PhoneTool) {
  try {
    openPhoneTool(tool)
  } catch {
    toast.error("Couldn’t open phone tools. Reopen Alook on your phone and try again.")
  }
}

export function PhoneAction({ tool, children }: { tool: PhoneTool; children: ReactNode }) {
  return <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={() => launch(tool)}>{children}</Button>
}

type Entry = {
  icon: LucideIcon
  title: string
  detail: string
} & ({ href: string } | { tool: PhoneTool; path: string })

const work: Entry[] = [
  { icon: CircleCheck, title: "Tasks & reminders", detail: "Plan a task and choose a bot to remind you.", href: toolHref("tasks") },
  { icon: CalendarDays, title: "Schedule", detail: "Review scheduled runs and recurring jobs.", href: "/c/me/schedule" },
  { icon: Bookmark, title: "Pinned tools", detail: "Keep Pages and frequently used links close at hand.", href: toolHref("pages") },
]
const linux: Entry[] = [
  { icon: Terminal, title: "Linux terminal", detail: "Run commands and install packages in Ubuntu.", tool: "terminal", path: "Tools → Linux terminal" },
  { icon: Monitor, title: "Linux desktop", detail: "Open a graphical session on your phone.", tool: "desktop", path: "Tools → Linux desktop" },
  { icon: Activity, title: "Automation rules", detail: "Choose which phone events trigger a task.", tool: "rules", path: "Tools → Automation rules" },
]
const settings: Entry[] = [
  { icon: Play, title: "Startup", detail: "Manage which machines reconnect at sign-in.", href: toolHref("startup") },
  { icon: Shield, title: "Privacy", detail: "Manage privacy and sensitive information.", href: "/c/me/privacy" },
]
const phoneSettings: Entry[] = [
  { icon: Shield, title: "Device permissions", detail: "Review access to notifications, files and accessibility.", tool: "permissions", path: "Settings → Device permissions" },
  { icon: MessageSquare, title: "Quick actions", detail: "Set up quick chat, the floating shortcut and your default bot.", tool: "quick", path: "Settings → Quick actions" },
  { icon: Activity, title: "Diagnostics", detail: "Check permissions and connection status.", tool: "diagnostics", path: "Settings → Diagnostics" },
  { icon: RefreshCw, title: "Check for updates", detail: "Check the Android app version.", tool: "updates", path: "Settings → Check for updates" },
  { icon: Settings, title: "Phone settings", detail: "Manage pairing, unread alerts and phone controls.", tool: "settings", path: "Settings → Phone settings" },
]

function ToolRow({ entry, phone, first }: { entry: Entry; phone: boolean; first: boolean }) {
  const router = useCommunityRouter()
  const [expanded, setExpanded] = useState(false)
  const help = "tool" in entry && !phone
  const content = <>
    <entry.icon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
    <span className="flex min-w-0 flex-1 flex-col gap-1">
      <span className="text-sm font-medium">{entry.title}</span>
      <span className="text-sm text-muted-foreground">{entry.detail}</span>
      {help && expanded && <span className="mt-1 text-sm">On Android, open Alook and go to {entry.path}.</span>}
    </span>
    {help ? <ChevronDown aria-hidden className={expanded ? "size-4 shrink-0 rotate-180" : "size-4 shrink-0"} /> : <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
  </>
  const className = `${first ? "alook-rounded-t-inherit " : ""}alook-rounded-b-inherit-last flex w-full items-center gap-4 p-4 text-left transition-colors hover:bg-accent/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring`
  if ("href" in entry) return <CommunityNavigationLink className={className} href={entry.href} onActivate={() => router.push(entry.href)}>{content}</CommunityNavigationLink>
  return <button type="button" className={className} aria-expanded={help ? expanded : undefined}
    onClick={() => phone ? launch(entry.tool) : setExpanded(!expanded)}>{content}</button>
}

export function ToolsMenu({ section, phone }: { section: "workbench" | "settings"; phone: boolean }) {
  const groups = section === "workbench" ? [work, linux] : [settings, phoneSettings]
  return groups.map((entries, index) => (
    <section key={index} className="flex flex-col gap-2">
      {index === 1 && <h2 className="text-sm font-medium text-muted-foreground">{phone ? "On this phone" : "On your Android phone"}</h2>}
      <Card className="gap-0 divide-y divide-border p-0">
        {entries.map((entry, i) => <ToolRow first={i === 0} key={entry.title} entry={entry} phone={phone} />)}
      </Card>
    </section>
  ))
}

export function MachineTools({ phone }: { phone: boolean }) {
  const router = useCommunityRouter()
  return <nav aria-label="Device tools" className="flex flex-wrap gap-2">
    <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={() => router.push(toolHref("files"))}><Folder />File transfer</Button>
    {phone && <PhoneAction tool="control"><Smartphone />Phone control</PhoneAction>}
    <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={() => router.push(toolHref("preview"))}><MonitorDot />Live screen</Button>
    {!phone && <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={() => router.push(toolHref("settings"))}><Settings />Settings</Button>}
  </nav>
}
