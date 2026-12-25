import { UnresolvedMainSkeleton } from "./unresolved-main-skeleton"
import { useT } from "@/lib/i18n"

export function ServerLandingPendingFrame() {
  const t = useT()
  return (
    <main
      aria-busy="true"
      aria-label={t("app.shell.loadingServer")}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <UnresolvedMainSkeleton />
    </main>
  )
}
