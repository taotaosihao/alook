"use client"

import type { ComponentProps } from "react"
import { overlayLoad } from "@/lib/overlay-load"
import { createPreloadableLazy } from "@/lib/preloadable-lazy"
import type { BotCallDialog as Dialog } from "./bot-call-dialog"

const dialog = createPreloadableLazy(() => import("./bot-call-dialog").then((module) => module.BotCallDialog))

export function BotCallDialog(props: ComponentProps<typeof Dialog>) {
  return <dialog.Component {...props} loadControl={overlayLoad(props.onEnd)} />
}
