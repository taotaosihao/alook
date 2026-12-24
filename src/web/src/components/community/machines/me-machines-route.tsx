"use client"

import { createPreloadableLazy } from "@/lib/preloadable-lazy"
import { ChevronLeft } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Skeleton } from "@/components/ui/skeleton"
import { useCommunityModuleLocation } from "@/contexts/community/module-route"
import { useCommunityMutationOrigin } from "@/hooks/community/community-origin"
import { useRetiredToolRedirect } from "@/hooks/community/use-retired-tool-redirect"
import { machineTool, toolHref } from "@/lib/community/navigation/machine-tools"
import { usePhoneTools } from "@/lib/community/phone-tools"
import { useT } from "@/lib/i18n"
import { useUiHandlers } from "@/stores/community"
import { HomeMobileHeader } from "../home-mobile-header"
import { HOME_TAB_COLUMN_CLASS } from "../home-tab-layout"
import { CommunityNavigationLink } from "../shell/community-navigation-link"
import { useCommunityPreviewNavigation } from "../shell/community-preview-navigation"
import { MachineList } from "./machine-list"
import { MachineTools, useOpenPhoneTool } from "./tools-menu"

const pendingTool = () => <Skeleton className="h-36 w-full" />
const Files = createPreloadableLazy(() => import("./device-files").then(m => m.DeviceFiles), pendingTool).Component
const Pages = createPreloadableLazy(() => import("./workbench-pages").then(m => m.WorkbenchPages), pendingTool).Component

function PhoneFiles() {
  const t = useT()
  const open = useOpenPhoneTool()
  return <div className="flex flex-col items-start gap-4">
    <p className="text-sm text-muted-foreground">{t("tools.phoneInboxDesc")}</p>
    <Button className="min-h-11 sm:min-h-9" onClick={() => open("files")}>{t("tools.phoneInbox")}</Button>
  </div>
}

export default function MeMachinesPage() {
  const t = useT()
  const uiHandlers = useUiHandlers()
  const { router, searchParams, routeCommitted } = useCommunityModuleLocation()
  const owner = useCommunityMutationOrigin().registry?.accountId
  const phone = usePhoneTools()
  const preview = useCommunityPreviewNavigation()
  const tool = machineTool(searchParams)
  useRetiredToolRedirect(!preview)
  if (!tool || preview) {
    return <MachineList onBack={() => uiHandlers.goBackMobile?.()} tools={!preview && <MachineTools phone={phone} />} />
  }

  const title = t(tool === "files" ? "tools.files" : "tools.pages")
  const back = () => router.push(toolHref(null))
  return <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid={`machine-tool-${tool}`} key={tool}>
    <HomeMobileHeader title={title} onBack={back} />
    <ScrollArea className="min-h-0 flex-1" viewportClassName="scroll-fade-y scroll-fade-4" contentClassName="p-4 sm:p-6">
      <div className={HOME_TAB_COLUMN_CLASS}>
        <div className="mx-auto flex max-w-2xl flex-col gap-6" key={owner}>
          <header className="hidden flex-col items-start gap-2 sm:flex">
            <CommunityNavigationLink href={toolHref(null)} onActivate={back}
              className="flex items-center gap-1 rounded-sm text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              <ChevronLeft className="size-4" aria-hidden="true" />{t("machines.title")}
            </CommunityNavigationLink>
            <h1 className="text-xl font-medium">{title}</h1>
          </header>
          {!owner || !routeCommitted ? pendingTool()
            : tool === "pages" ? <Pages ownerUserId={owner} />
            : phone ? <PhoneFiles /> : <Files />}
        </div>
      </div>
    </ScrollArea>
  </div>
}
