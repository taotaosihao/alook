"use client"

import { useEffect, useRef, useState } from "react"
import type { DaemonAutostartAction, DaemonAutostartStatus } from "@alook/shared"
import { getDesktopDaemonAutostart, changeDesktopDaemonAutostart } from "@/lib/community/desktop-daemon-autostart"
import { translate } from "@/lib/i18n"

function message(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === "string" ? error : translate("people.machines.startupReadFailed")
}

export function useDaemonAutostart(machineId: string, ownerUserId: string, open: boolean, remote = false) {
  const [status, setStatus] = useState<DaemonAutostartStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [reload, setReload] = useState(0)
  const request = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    request.current = controller
    void (async () => {
      await Promise.resolve()
      if (controller.signal.aborted) return
      setStatus(null); setError(null); setPending(false)
      if (!open) return
      try {
        const value = await getDesktopDaemonAutostart(machineId, ownerUserId, remote)
        if (!controller.signal.aborted) setStatus(value)
      } catch (reason) { if (!controller.signal.aborted) setError(message(reason)) }
    })()
    return () => controller.abort()
  }, [open, machineId, ownerUserId, remote, reload])

  const change = async (action: DaemonAutostartAction) => {
    if (pending) return
    const controller = request.current
    if (!controller || controller.signal.aborted) return
    setPending(true); setError(null)
    try {
      const next = await changeDesktopDaemonAutostart(machineId, ownerUserId, action, remote)
      if (!controller.signal.aborted) setStatus(next)
    } catch (reason) {
      if (controller.signal.aborted) return
      setError(message(reason)); setStatus(null)
      try {
        const next = await getDesktopDaemonAutostart(machineId, ownerUserId, remote)
        if (!controller.signal.aborted) setStatus(next)
      } catch {}
    } finally { if (!controller.signal.aborted) setPending(false) }
  }
  return { status, error, pending, change, refresh: () => setReload(value => value + 1) }
}
