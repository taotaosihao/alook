import { useEffect, useSyncExternalStore } from "react"

export type PhoneTool = "settings" | "control" | "preview" | "files" | "terminal" | "desktop" |
  "rules" | "pages" | "permissions" | "quick" | "diagnostics" | "updates"

type PhoneToolsBridge = { postMessage: (action: PhoneTool) => void }

function phoneToolsBridge(): PhoneToolsBridge | undefined {
  if (typeof window === "undefined" || window !== window.top || window.location.origin !== "https://agents.gewulogic.com") return
  const bridge = (window as Window & { alookPhoneTools?: PhoneToolsBridge }).alookPhoneTools
  return typeof bridge?.postMessage === "function" ? bridge : undefined
}

const subscribe = () => () => {}
const getSnapshot = () => phoneToolsBridge() !== undefined
const getServerSnapshot = () => false

export function usePhoneTools(): boolean {
  const available = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
  useEffect(() => {
    if (available) document.documentElement.setAttribute("data-alook-phone-tools", "")
  }, [available])
  return available
}

export function openPhoneTool(tool: PhoneTool): void {
  const bridge = phoneToolsBridge()
  if (!bridge) throw new Error("Open Alook on your Android phone to use this tool.")
  bridge.postMessage(tool)
}
