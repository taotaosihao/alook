import { useEffect } from "react"
import { useCommunityModuleLocation } from "@/contexts/community/module-route"
import { retiredToolHref } from "@/lib/community/navigation/machine-tools"

/** Sends links to tools that moved elsewhere to their new page. */
export function useRetiredToolRedirect(enabled: boolean): void {
  const { router, searchParams, routeCommitted } = useCommunityModuleLocation()
  const moved = retiredToolHref(searchParams)
  useEffect(() => {
    if (routeCommitted && enabled && moved) router.replace(moved)
  }, [enabled, moved, routeCommitted, router])
}
