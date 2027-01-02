"use client"

import type { LucideIcon } from "lucide-react"
import { toast } from "sonner"
import { Activity, Bookmark, ChevronRight, Download, Folder, MessageSquare, Monitor, Shield, Smartphone } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { useCommunityRouter } from "@/contexts/community/module-route"
import { toolHref } from "@/lib/community/navigation/machine-tools"
import { openPhoneTool, type PhoneTool } from "@/lib/community/phone-tools"
import { useT } from "@/lib/i18n"
import type { MessageKey } from "@/lib/i18n/messages/en"

const buttonSize = "min-h-11 sm:min-h-9"

const phoneTools: { tool: PhoneTool; icon: LucideIcon; title: MessageKey; detail: MessageKey }[] = [
  { tool: "permissions", icon: Shield, title: "tools.phonePermissions", detail: "tools.phonePermissionsDesc" },
  { tool: "control", icon: Smartphone, title: "tools.phoneControl", detail: "tools.phoneControlDesc" },
  { tool: "quick", icon: MessageSquare, title: "tools.phoneQuick", detail: "tools.phoneQuickDesc" },
  { tool: "rules", icon: Activity, title: "tools.phoneRules", detail: "tools.phoneRulesDesc" },
  { tool: "runtime", icon: Monitor, title: "tools.phoneLinux", detail: "tools.phoneLinuxDesc" },
  { tool: "updates", icon: Download, title: "tools.phoneUpdates", detail: "tools.phoneUpdatesDesc" },
]

export function useOpenPhoneTool() {
  const t = useT()
  return (tool: PhoneTool) => {
    try {
      openPhoneTool(tool)
    } catch {
      toast.error(t("tools.openFailed"))
    }
  }
}

export function PhoneSettingsSection() {
  const t = useT()
  const open = useOpenPhoneTool()
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-medium text-muted-foreground">{t("tools.thisPhone")}</h2>
      <Card className="gap-0 divide-y divide-border p-0">
        {phoneTools.map(({ tool, icon: Icon, title, detail }, index) => (
          <button
            key={tool}
            type="button"
            className={`${index === 0 ? "alook-rounded-t-inherit " : ""}alook-rounded-b-inherit-last flex w-full items-center gap-4 p-4 text-left transition-colors hover:bg-accent/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring`}
            onClick={() => open(tool)}
          >
            <Icon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-sm font-medium">{t(title)}</span>
              <span className="text-sm text-muted-foreground">{t(detail)}</span>
            </span>
            <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          </button>
        ))}
      </Card>
    </section>
  )
}

export function MachineTools({ phone }: { phone: boolean }) {
  const t = useT()
  const router = useCommunityRouter()
  const open = useOpenPhoneTool()
  return (
    <div className="flex flex-col gap-4">
      <nav aria-label={t("tools.navAria")} className="flex flex-wrap gap-2">
        <Button variant="outline" className={buttonSize} onClick={() => phone ? open("files") : router.push(toolHref("files"))}>
          <Folder aria-hidden="true" />{t("tools.files")}
        </Button>
        <Button variant="outline" className={buttonSize} onClick={() => router.push(toolHref("pages"))}>
          <Bookmark aria-hidden="true" />{t("tools.pages")}
        </Button>
      </nav>
    </div>
  )
}
