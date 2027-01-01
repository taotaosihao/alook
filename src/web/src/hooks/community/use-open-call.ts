import { useCallback, useEffect, useSyncExternalStore } from "react"
import { toast } from "sonner"
import { callStore, type OpenCall } from "@/lib/community/calls/call-store"
import { meetingStore } from "@/lib/community/meetings/meeting-store"
import { useT } from "@/lib/i18n"

export function useOpenCall() {
  return useSyncExternalStore(callStore.subscribe, callStore.read, callStore.readOnServer)
}

export function useCallEndsWithHost() {
  useEffect(() => callStore.attach(), [])
}

/** A call and a meeting would hear each other, so only one of them has the microphone. */
export function useStartCall() {
  const t = useT()
  return useCallback((call: OpenCall) => {
    const { recording } = meetingStore.read()
    if (recording && recording.phase !== "stopped") {
      toast.error(t("call.duringMeeting"))
      return
    }
    const running = callStore.read().call
    callStore.start(call)
    if (running && running.dm.id !== call.dm.id) toast.error(t("call.alreadyOpen", { name: running.dm.name }))
  }, [t])
}

/** Whether a meeting may listen now. Says why not. */
export function useMeetingMayListen() {
  const t = useT()
  return useCallback(() => {
    if (!callStore.read().call) return true
    toast.error(t("call.beforeMeeting"))
    return false
  }, [t])
}
