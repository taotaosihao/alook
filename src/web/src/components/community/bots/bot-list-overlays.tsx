import { overlayLoad } from "@/lib/overlay-load"
import { createPreloadableLazy } from "@/lib/preloadable-lazy"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"

const AgentHelpGallery = createPreloadableLazy(
  () => import("@/components/community/onboarding-tiles/agent-help-gallery").then((m) => m.AgentHelpGallery),
).Component
const CreateBotSheet = createPreloadableLazy(
  () => import("./create-bot-sheet").then((m) => m.CreateBotSheet),
).Component
const EditBotSheet = createPreloadableLazy(
  () => import("./edit-bot-sheet").then((m) => m.EditBotSheet),
).Component
Object.assign(AgentHelpGallery, { displayName: "AgentHelpGallery" })
Object.assign(CreateBotSheet, { displayName: "CreateBotSheet" })
Object.assign(EditBotSheet, { displayName: "EditBotSheet" })

import { BotMembershipsSheet } from "./bot-memberships-sheet"
import { BotWebhooksSheet } from "./bot-webhooks-sheet"
import { BotActivityModal } from "./bot-activity-dialog"
import { BugReportDialog } from "./bug-report-dialog"
import type { BotListController, BotListOverlaySlots } from "./bot-list-types"
import { BillingSheet } from "@/components/community/billing/billing-sheet"
import { translate } from "@/lib/i18n"

export function renderBotListOverlaySlots(
  controller: BotListController,
): BotListOverlaySlots {
  return {
    billing: <BillingSheet open={controller.billingOpen && controller.canShowLimit} onOpenChange={controller.setBillingOpen} summary={controller.planSummary} offers={controller.billingOffers} onViewPlan={controller.viewPlan} />,
    create: (
      <CreateBotSheet loadControl={overlayLoad(() => controller.setCreateOpen(false), controller.createOpen)}
        open={controller.createOpen}
        onOpenChange={controller.setCreateOpen}
        onAskBotToCreate={controller.bots.length ? controller.askBotToCreate : undefined}
        askingBotToCreate={controller.startingBotChat}
      />
    ),
    help: (
      <AgentHelpGallery loadControl={overlayLoad(() => controller.setHelpOpen(false), controller.helpOpen)} open={controller.helpOpen} onOpenChange={controller.setHelpOpen} />
    ),
    edit: (
      <EditBotSheet loadControl={overlayLoad(() => controller.setEditOpen(false), controller.editOpen)}
        bot={controller.editingBot}
        open={controller.editOpen}
        onOpenChange={controller.setEditOpen}
      />
    ),
    memberships: controller.membershipBot ? <BotMembershipsSheet key={`memberships:${controller.membershipsGeneration}`} bot={controller.membershipBot} open={controller.membershipsOpen} onOpenChange={controller.setMembershipsOpen} /> : null,
    webhooks: controller.webhooksBot ? <BotWebhooksSheet key={`webhooks:${controller.webhooksGeneration}`} bot={controller.webhooksBot} open={controller.webhooksOpen} onOpenChange={controller.setWebhooksOpen} /> : null,
    activity: (
      <BotActivityModal
        key={`activity:${controller.activityGeneration}`}
        bot={controller.activityBot}
        open={controller.activityOpen}
        onOpenChange={controller.onActivityOpenChange}
        onOpenChangeComplete={(open) => controller.onActivityOpenChangeComplete(
          open,
          controller.activityGeneration,
        )}
      />
    ),
    bug: controller.bugReportBot ? (
      <BugReportDialog
        key={`bug:${controller.bugReportBot.id}`}
        bot={controller.bugReportBot}
        open={controller.bugReportOpen}
        onOpenChange={controller.setBugReportOpen}
      />
    ) : null,
    deleteDialog: (
      <ConfirmDialog
        alert
        open={!!controller.confirmDelete}
        onOpenChange={(open) => !open && controller.setConfirmDelete(null)}
        title={translate("machines.deleteTitle", { name: controller.confirmDelete?.name ?? "" })}
        description={translate("people.bots.thisBotWillBeRemovedFrom")}
        confirmLabel={translate("machines.delete")}
        onConfirm={controller.deleteConfirmedBot}
      />
    ),
    resetDialog: (
      <ConfirmDialog
        alert
        open={!!controller.confirmReset}
        onOpenChange={(open) => !open && controller.setConfirmReset(null)}
        title={translate("people.bots.restartThisBot")}
        description={translate("people.bots.theBotWillStopWhatIts")}
        confirmLabel={translate("machines.restart")}
        confirmTestId="bot-reset-confirm"
        onConfirm={controller.resetConfirmedBot}
      />
    ),
    resetMachineDialog: (
      <ConfirmDialog
        alert
        open={!!controller.confirmResetMachine}
        onOpenChange={(open) => !open && controller.setConfirmResetMachine(null)}
        title={translate("people.bots.restartAllBotsOnMachine", { machine: controller.confirmResetMachine ? controller.machineName(controller.confirmResetMachine) : translate("people.bots.thisMachine") })}
        description={translate("people.bots.everyBotOnThisMachineWill")}
        confirmLabel={translate("people.bots.restartAll")}
        confirmTestId="machine-reset-all-confirm"
        onConfirm={controller.resetConfirmedMachine}
      />
    ),
  }
}
