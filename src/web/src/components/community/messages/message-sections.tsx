"use client"

import { useState } from "react"
import { automaticMessage, splitMessageSections, type MessageSection } from "@alook/shared"
import { Bell, Bookmark, ChevronRight, Smartphone } from "@/components/icons/lucide"
import { ScrollArea } from "@/components/ui/scroll-area"
import { useT } from "@/lib/i18n"
import { cn } from "@/lib/utils"

const LABELS = { 屏幕: "chat.section.screen", 分享: "chat.section.shared", 整理成笔记: "chat.section.note", 梳理笔记: "chat.section.tidy" } as const
const AUTOMATIC_LABELS = { 待办提醒: "chat.section.reminder", 手机规则: "chat.section.phoneRule" } as const

export interface MessageParts {
  text: string
  sections: MessageSection[]
  automatic: MessageSection | null
}

/** Only the viewer's own messages can be automatic, so nobody else can dress a message up as one. */
export function messageParts(content: string, own: boolean): MessageParts {
  const automatic = own ? automaticMessage(content) : null
  if (automatic) return { text: "", sections: [], automatic }
  return { ...splitMessageSections(content), automatic: null }
}

export function MessageSections({ sections }: { sections: readonly MessageSection[] }) {
  if (sections.length === 0) return null
  return <div className="flex min-w-0 flex-col items-start gap-1">{sections.map((section, index) => <Section key={index} section={section} />)}</div>
}

function Section({ section }: { section: MessageSection }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [kind = "", ...rest] = section.title.split(" · ")
  const label = Object.hasOwn(LABELS, kind) ? t(LABELS[kind as keyof typeof LABELS]) : kind
  const isNote = kind === "整理成笔记" || kind === "梳理笔记"
  const Icon = isNote ? Bookmark : Smartphone
  return (
    <div data-slot="message-section" className="min-w-0 max-w-full text-xs text-muted-foreground">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="relative flex min-h-7 max-w-full items-center gap-1.5 rounded-md bg-muted px-2 text-left transition-colors duration-150 after:absolute after:-inset-y-2 after:inset-x-0 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:after:hidden"
      >
        <Icon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">{[label, ...(isNote ? [] : rest)].join(" · ")}</span>
        <ChevronRight className={cn("size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none", open && "rotate-90")} aria-hidden="true" />
      </button>
      {open ? (
        <ScrollArea className="mt-1 max-h-60 rounded-md bg-muted" viewportClassName="max-h-60" contentClassName="p-2">
          <p className="wrap-anywhere whitespace-pre-wrap select-text">{section.body}</p>
        </ScrollArea>
      ) : null}
    </div>
  )
}

export function AutomaticMessageBody({ message }: { message: MessageSection }) {
  const t = useT()
  const label = Object.hasOwn(AUTOMATIC_LABELS, message.title) ? t(AUTOMATIC_LABELS[message.title as keyof typeof AUTOMATIC_LABELS]) : message.title
  return (
    <div data-slot="automatic-message" className="min-w-0 rounded-lg bg-muted px-3 py-2 text-sm">
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Bell className="size-3.5 shrink-0" aria-hidden="true" />
        {t("chat.section.automatic", { label })}
      </p>
      <p className="mt-1 wrap-anywhere whitespace-pre-wrap select-text">{message.body}</p>
    </div>
  )
}
