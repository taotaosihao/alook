"use client"

import { createPreloadableLazy } from "@/lib/preloadable-lazy"
import { ChevronLeft } from "@/components/icons/lucide"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Skeleton } from "@/components/ui/skeleton"
import { useCommunityModuleLocation } from "@/contexts/community/module-route"
import { useCommunityMutationOrigin } from "@/hooks/community/community-origin"
import { machineTool, toolHref, toolSection, toolTitles } from "@/lib/community/navigation/machine-tools"
import { usePhoneTools } from "@/lib/community/phone-tools"
import { useUiHandlers } from "@/stores/community"
import { HomeMobileHeader } from "../home-mobile-header"
import { HOME_TAB_COLUMN_CLASS } from "../home-tab-layout"
import { CommunityNavigationLink } from "../shell/community-navigation-link"
import { useCommunityPreviewNavigation } from "../shell/community-preview-navigation"
import { MachineList } from "./machine-list"
import { ToolMachines } from "./tools-machines"
import { MachineTools, PhoneAction, ToolsMenu } from "./tools-menu"

const pendingTool = () => <Skeleton className="h-36 w-full" />
const Files = createPreloadableLazy(() => import("./device-files").then(m => m.DeviceFiles), pendingTool).Component
const Tasks = createPreloadableLazy(() => import("./workbench-todos").then(m => m.WorkbenchTodos), pendingTool).Component
const Pages = createPreloadableLazy(() => import("./workbench-pages").then(m => m.WorkbenchPages), pendingTool).Component

export default function MeMachinesPage() {
  const uiHandlers = useUiHandlers()
  const { router, searchParams, routeCommitted } = useCommunityModuleLocation()
  const owner = useCommunityMutationOrigin().registry?.accountId
  const phone = usePhoneTools()
  const preview = useCommunityPreviewNavigation()
  const tool = machineTool(searchParams)
  const back = () => uiHandlers.goBackMobile?.()
  if (!tool || preview) return <MachineList onBack={back} tools={!preview && <MachineTools phone={phone} />} />

  const parent = toolSection(tool)
  const nested = tool !== parent
  const returnToParent = () => router.push(toolHref(parent))
  return <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid={`machine-tool-${tool}`} key={tool}>
    <HomeMobileHeader title={toolTitles[tool]} onBack={nested ? returnToParent : back} />
    <ScrollArea className="min-h-0 flex-1" viewportClassName="scroll-fade-y scroll-fade-4" contentClassName="p-4 sm:p-6">
      <div className={HOME_TAB_COLUMN_CLASS}>
        <div className="mx-auto flex max-w-2xl flex-col gap-6" key={owner}>
          <header className="hidden flex-col items-start gap-2 sm:flex">
            {nested && <CommunityNavigationLink href={toolHref(parent)} onActivate={returnToParent}
              className="flex items-center gap-1 rounded-sm text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              <ChevronLeft className="size-4" />{parent ? toolTitles[parent] : "Machines"}
            </CommunityNavigationLink>}
            <h1 className="text-xl font-medium">{toolTitles[tool]}</h1>
          </header>
          {!owner || !routeCommitted ? pendingTool() : <>
            {(tool === "settings" || tool === "workbench") && <ToolsMenu section={tool} phone={phone} />}
            {tool === "files" && <>
              {phone && <PhoneAction tool="files">Open this phone’s inbox</PhoneAction>}
              <Files />
            </>}
            {tool === "tasks" && <Tasks />}
            {tool === "pages" && <>
              {phone && <PhoneAction tool="pages">Open this phone’s pinned tools</PhoneAction>}
              <Pages ownerUserId={owner} />
            </>}
            {(tool === "preview" || tool === "startup") && <ToolMachines owner={owner} phone={phone} startup={tool === "startup"} />}
          </>}
        </div>
      </div>
    </ScrollArea>
  </div>
}
