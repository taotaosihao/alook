"use client"

import { useState } from "react"
import { X } from "@/components/icons/lucide"
import { IconButton } from "@/components/ui/icon-button"
import { useScreenPart } from "@/hooks/community/use-meetings"
import { screenPartAt } from "@/lib/community/meetings/screen-recordings"
import { useT } from "@/lib/i18n"

/** Plays the recording of this device from one moment on, part after part. */
export function MeetingReplay({ id, starts, atMs, onClose }: { id: string; starts: readonly number[]; atMs: number; onClose: () => void }) {
  const t = useT()
  const [startMs, setStartMs] = useState(() => screenPartAt(starts, atMs) ?? starts[0]!)
  const url = useScreenPart(id, startMs)
  const next = starts.find((start) => start > startMs)
  return (
    <div className="relative border-b bg-muted">
      {url ? (
        <video
          key={url} src={url} controls autoPlay playsInline aria-label={t("meetings.replay")} className="aspect-video w-full"
          onLoadedMetadata={({ currentTarget }) => { currentTarget.currentTime = Math.max(0, atMs - startMs) / 1_000 }}
          onEnded={() => { if (next !== undefined) setStartMs(next) }}
        />
      ) : <div className="aspect-video w-full" />}
      <IconButton variant="outline" size="icon-sm" className="absolute top-2 right-2 size-11 sm:size-7" tooltip={t("meetings.replayClose")} onClick={onClose}><X className="size-4" /></IconButton>
    </div>
  )
}
