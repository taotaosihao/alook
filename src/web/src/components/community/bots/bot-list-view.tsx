import { ConversationResolutionErrorFrame } from "../channels/conversation-resolution-error-frame"
import { isPresenceOnline } from "@alook/shared"
import { BarChart3, Bot, HelpCircle } from "@/components/icons/lucide";
import { Button } from "@/components/ui/button"
import { IconButton } from "@/components/ui/icon-button"
import { Card } from "@/components/ui/card"
import { ScrollArea } from "@/components/ui/scroll-area"
import { createPreloadableLazy } from "@/lib/preloadable-lazy"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { tid } from "@/lib/community/testids"
import { HomeMobileHeader } from "../home-mobile-header"
import { HOME_TAB_COLUMN_CLASS } from "../home-tab-layout"
import { canUpgradePlan } from "@/lib/billing/plan-upgrade"
import { CapacityUpgradeStrip } from "../billing/plan-upgrade-prompts"
import { BotActiveSummary } from "./bot-active-summary"
import { renderBotMachineGroup } from "./bot-list-machine-group"
import { renderBotListOverlaySlots } from "./bot-list-overlays"
import { BotListSkeleton } from "./bot-list-skeleton"
import { BotTokenUsagePanelSlot, preloadBotTokenUsagePanel } from "./bot-token-usage-panel-lazy"
import { BotTokenUsageSkeleton } from "./bot-token-usage-skeleton"
import type { BotListController, BotListProps } from "./bot-list-types"
import { translate } from "@/lib/i18n"

export { BotListSkeleton }

const CreateTile = createPreloadableLazy(
  () => import("@/components/community/onboarding-tiles/create-tile").then((m) => m.CreateTile),
  undefined, { silent: true },
).Component

export function renderBotListView(
  { onBack }: BotListProps,
  controller: BotListController,
  overlaySlots?: ReturnType<typeof renderBotListOverlaySlots>,
) {
  const backBar = <HomeMobileHeader title={translate("sidebar.myBots")} onBack={onBack} />

  if (controller.isLoading && controller.bots.length === 0) {
    return (
      <BotListSkeleton
        onBack={onBack}
        activeTab={controller.activeTab}
        usageSlot={<BotTokenUsageSkeleton />}
      />
    )
  }

  if (controller.initialError) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {backBar}
        <ConversationResolutionErrorFrame as="div" retrying={controller.retryingInitialLoad} onRetry={controller.retryInitialLoad} />
      </div>
    )
  }

  const overlays = overlaySlots ?? renderBotListOverlaySlots(controller)

  if (controller.bots.length === 0) {
    const machinesError = Boolean(controller.machinesError)
    const needsMachine = !controller.machinesLoading && !controller.machinesUnknown && !machinesError && controller.machines.length === 0
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {backBar}
        <div data-slot="empty-state" className="flex flex-1 flex-col items-center justify-center gap-4 p-12 text-center">
          <div className="w-full max-w-70 overflow-hidden rounded-xl">
            <div className="aspect-200/130 w-full">
              <CreateTile />
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-medium text-foreground">
              {machinesError ? translate("people.bots.couldntCheckMachines") : needsMachine ? translate("people.bots.connectAMachineFirst") : translate("people.bots.noBotsYet")}
            </h2>
            <p className="max-w-md text-sm text-muted-foreground">
              {machinesError
                ? translate("people.bots.weCouldntLoadYourMachineStatus")
                : needsMachine
                  ? translate("people.bots.botsNeedAConnectedMachineTo")
                  : translate("people.bots.createABotAndChatWith")}
            </p>
          </div>
          <div data-onboarding-target="create-bot" className="w-fit">
            {machinesError && controller.retryMachines ? (
              <Button
                type="button"
                variant="outline"
                onClick={controller.retryMachines}
                disabled={controller.retryingMachines}
              >
                {controller.retryingMachines ? translate("people.common.retrying") : translate("pins.retry")}
              </Button>
            ) : (
              <Button
                onClick={needsMachine ? controller.openMachines : controller.openCreate}
                disabled={controller.machinesLoading || controller.machinesUnknown || !needsMachine && controller.isCreateDisabled && !controller.canShowLimit}
                data-testid={!needsMachine ? tid.createBot : undefined}
              >
                {controller.machinesLoading ? translate("people.bots.checkingMachines") : controller.machinesUnknown ? translate("people.bots.machineStatusUnknown") : needsMachine ? translate("machines.connect") : controller.createLabel}
              </Button>
            )}
          </div>
          {controller.planSummary?.isFounder && <p className="text-sm text-muted-foreground">{translate("people.bots.founderPlan")}</p>}
        </div>
        {overlays.create}
        {overlays.billing}
      </div>
    )
  }

  const canUpgradeBots = canUpgradePlan("bot", controller.planSummary, controller.billingOffers)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {backBar}
      <ScrollArea className="min-h-0 flex-1" viewportClassName="scroll-fade-y scroll-fade-4" contentClassName="flex flex-col gap-6 p-6">
        <div data-slot="home-tab-column" className={`${HOME_TAB_COLUMN_CLASS} flex flex-col gap-6`}>
          <header className="flex items-center justify-between gap-4">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <h1 className={onBack ? "text-xl font-medium text-foreground max-sm:sr-only" : "text-xl font-medium text-foreground"}>{translate("sidebar.myBots")}</h1>
              {!controller.hidePlanSummary ? (
                <BotActiveSummary onViewPlan={controller.viewPlan} summary={controller.planSummary} isFounder={controller.planSummary?.isFounder} />
              ) : null}
            </div>
            <div className="flex items-center gap-1">
              <IconButton
                variant="ghost"
                size="icon"
                tooltip={translate("people.bots.howYourAgentWorks")}
                onClick={() => controller.setHelpOpen(true)}
                className="text-muted-foreground hover:text-foreground"
              >
                <HelpCircle className="size-5" />
              </IconButton>
              <div data-onboarding-target="create-bot" className="w-fit">
                <Button
                  onClick={controller.openCreate}
                  disabled={controller.isCreateDisabled && !controller.canShowLimit}
                  data-testid={tid.createBot}
                  title={
                    controller.isCreateDisabled
                      ? canUpgradeBots
                        ? translate("people.bots.botLimitReachedClickToUpgrade")
                        : translate("people.bots.botLimitReachedDeleteABot")
                      : undefined
                  }
                >{controller.createLabel}</Button>
              </div>
            </div>
          </header>

          <CapacityUpgradeStrip kind="bot" summary={controller.planSummary} offers={controller.billingOffers} onUpgrade={controller.viewPlan} testId={tid.myBotsCapacityBanner} />

          <Tabs
            value={controller.activeTab ?? "manage"}
            onValueChange={(value) => {
              if (value === "manage" || value === "usage") controller.setActiveTab?.(value)
            }}
            className="flex-1 gap-6"
          >
            <TabsList aria-label={translate("people.bots.myBotsSections")} className="h-auto w-fit shrink-0 scrollbar-none">
              <TabsTrigger value="manage" data-testid={tid.myBotsTab("manage")} className="min-h-11 px-4 sm:min-h-9">
                <Bot aria-hidden="true" className="size-4" />
                {translate("people.bots.manage")}
              </TabsTrigger>
              <TabsTrigger
                value="usage"
                data-testid={tid.myBotsTab("usage")}
                onMouseEnter={() => {
                  preloadBotTokenUsagePanel()
                  controller.prefetchUsage?.()
                }}
                onFocus={() => {
                  preloadBotTokenUsagePanel()
                  controller.prefetchUsage?.()
                }}
                className="min-h-11 px-4 sm:min-h-9"
              >
                <BarChart3 aria-hidden="true" className="size-4" />
                {translate("people.bots.usage")}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="manage" className="flex flex-col gap-4">
              {(() => {
                const statusFilter = controller.statusFilter ?? "all"
                const onlineBots = controller.bots.filter((bot) => isPresenceOnline(bot.presence)).length
                const offlineBots = controller.bots.length - onlineBots
                const filteredGroups = statusFilter === "all"
                  ? controller.groups
                  : controller.groups
                      .map((group) => ({
                        ...group,
                        bots: group.bots.filter((bot) =>
                          statusFilter === "online"
                            ? isPresenceOnline(bot.presence)
                            : !isPresenceOnline(bot.presence),
                        ),
                      }))
                      .filter((group) => group.bots.length > 0)
                return (
                  <>
                    {controller.bots.length > 1 && controller.setStatusFilter && (
                      <div
                        role="group"
                        aria-label={translate("people.bots.filterBotsByStatus")}
                        data-slot="bot-status-filter"
                        className="flex flex-wrap items-center gap-1.5"
                      >
                        {(
                          [
                            { id: "all", label: translate("people.bots.allCount", { count: controller.bots.length }) },
                            { id: "online", label: translate("people.bots.onlineCount", { count: onlineBots }) },
                            { id: "offline", label: translate("people.bots.offlineCount", { count: offlineBots }) },
                          ] as const
                        ).map((option) => (
                          <button
                            key={option.id}
                            type="button"
                            aria-pressed={statusFilter === option.id}
                            onClick={() => controller.setStatusFilter?.(option.id)}
                            className={`rounded-full border px-3 py-1 text-xs font-medium tabular-nums transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${statusFilter === option.id ? "border-foreground/20 bg-foreground text-background" : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"}`}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    )}
                    {filteredGroups.length === 0 ? (
                      <Card className="flex flex-col items-center justify-center gap-2 p-8 text-center">
                        <p className="text-sm font-medium text-foreground">
                          {statusFilter === "online" ? translate("people.bots.noOnlineBots") : translate("people.bots.noOfflineBots")}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {statusFilter === "online"
                            ? translate("people.bots.noneOfYourBotsAreCurrently")
                            : translate("people.bots.allOfYourBotsAreCurrently")}
                        </p>
                      </Card>
                    ) : (
                      <div className="flex flex-col gap-6">
                        {filteredGroups.map((group) => renderBotMachineGroup(group, controller))}
                      </div>
                    )}
                  </>
                )
              })()}
            </TabsContent>
            <TabsContent value="usage" className="flex flex-col">
              {controller.usageLoading ? (
                <BotTokenUsageSkeleton />
              ) : controller.usageError ? (
                <Card data-shell="cassette" className="flex flex-col items-center justify-center gap-3 p-8 text-center">
                  <p className="text-sm font-medium text-foreground">{translate("people.bots.couldntLoadTokenUsage")}</p>
                  <Button variant="outline" size="sm" onClick={() => controller.retryUsageLoad?.()}>
                    {translate("pins.retry")}
                  </Button>
                </Card>
              ) : (
                <BotTokenUsagePanelSlot
                  groups={controller.usageGroups ?? controller.groups}
                  machineName={controller.machineName}
                  windowDays={controller.usageWindowDays ?? 30}
                  onWindowDaysChange={(days) => controller.setUsageWindowDays?.(days)}
                />
              )}
            </TabsContent>
          </Tabs>
        </div>
      </ScrollArea>

      {overlays.create}
      {overlays.billing}
      {overlays.help}
      {overlays.edit}
      {overlays.memberships}
      {overlays.webhooks}
      {overlays.activity}
      {overlays.bug}
      {overlays.deleteDialog}
      {overlays.resetDialog}
      {overlays.resetMachineDialog}
    </div>
  )
}
