"use client"

import { useAtom, useCreateAtom } from "@tanstack/react-store"
import { toast } from "sonner"
import { MessageSquareLock } from "@/components/icons/lucide"
import { Card, CardContent } from "@/components/ui/card"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { ConversationResolutionErrorFrame } from "../channels/conversation-resolution-error-frame"
import { toastApiError } from "@/lib/api/client"
import { tid } from "@/lib/community/testids"
import { useT } from "@/lib/i18n"
import {
  useServerMyPreferences,
  useUpdateServerMyPreferences,
} from "@/hooks/community/use-server-preferences"

export function ServerBotPrivacyView({
  hideMyBots,
  allowWithoutOwner,
  unattendedChannelCount = 0,
  disabled = false,
  onToggleHideMyBots,
  onToggleAllowWithoutOwner,
}: {
  hideMyBots: boolean
  allowWithoutOwner: boolean
  unattendedChannelCount?: number
  disabled?: boolean
  onToggleHideMyBots: (checked: boolean) => void
  onToggleAllowWithoutOwner: (checked: boolean) => void
}) {
  const t = useT()
  return (
    <div className="space-y-4">
      <Card size="sm">
        <CardContent className="flex items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="text-sm font-medium text-foreground">
              {t("app.settings.botPrivacy.hide")}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("app.settings.botPrivacy.hideDesc")}
            </p>
          </div>
          <Switch
            data-testid={tid.serverHideMyBotsSwitch}
            aria-label={t("app.settings.botPrivacy.hide")}
            checked={hideMyBots}
            disabled={disabled}
            onCheckedChange={onToggleHideMyBots}
            className="mt-0.5"
          />
        </CardContent>
      </Card>

      <Card size="sm">
        <CardContent className="flex items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="text-sm font-medium text-foreground">
              {t("app.settings.botPrivacy.allow")}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("app.settings.botPrivacy.allowDesc")}
            </p>
          </div>
          <Switch
            data-testid={tid.serverBotPrivacySwitch}
            aria-label={t("app.settings.botPrivacy.allow")}
            checked={allowWithoutOwner}
            disabled={disabled}
            onCheckedChange={onToggleAllowWithoutOwner}
            className="mt-0.5"
          />
        </CardContent>
      </Card>

      <Card size="sm" className="bg-muted/35">
        <CardContent className="flex items-start gap-2.5 text-xs leading-relaxed text-muted-foreground">
          <MessageSquareLock className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {allowWithoutOwner
              ? unattendedChannelCount > 0
                ? t(unattendedChannelCount === 1 ? "app.settings.botPrivacy.unattendedOne" : "app.settings.botPrivacy.unattendedMany", { count: unattendedChannelCount })
                : t("app.settings.botPrivacy.others")
              : t("app.settings.botPrivacy.only")}
          </span>
        </CardContent>
      </Card>
    </div>
  )
}

export function ServerBotPrivacyPanel({ serverId }: { serverId: string }) {
  const t = useT()
  const prefsQuery = useServerMyPreferences(serverId, true)
  const updatePrefs = useUpdateServerMyPreferences()
  const [confirmAutoJoinOpen, setConfirmAutoJoinOpen] = useAtom(useCreateAtom(false))

  const hideMyBots = prefsQuery.data?.hideMyBots ?? true
  const allowWithoutOwner = prefsQuery.data?.allowBotInPrivateWithoutOwner ?? false
  const unattendedChannels = prefsQuery.data?.unattendedPrivateChannels ?? []

  const commitHideMyBotsToggle = (nextValue: boolean) => {
    updatePrefs.mutate(
      { serverId, hideMyBots: nextValue },
      {
        onSuccess: () => {
          toast(t("app.settings.botPrivacy.updated"))
        },
        onError: (error) => toastApiError(error, t("app.settings.botPrivacy.updateError")),
      },
    )
  }

  const commitAllowWithoutOwnerToggle = (nextValue: boolean) => {
    updatePrefs.mutate(
      { serverId, allowBotInPrivateWithoutOwner: nextValue },
      {
        onSuccess: (res) => {
          if (!nextValue && res.joinedChannels.length > 0) {
            toast(t(res.joinedChannels.length === 1 ? "app.settings.botPrivacy.joinedOne" : "app.settings.botPrivacy.joinedMany", { count: res.joinedChannels.length }))
          } else {
            toast(t("app.settings.botPrivacy.updated"))
          }
        },
        onError: (error) => toastApiError(error, t("app.settings.botPrivacy.updateError")),
      },
    )
  }

  const handleAllowWithoutOwnerToggle = (checked: boolean) => {
    if (!checked && unattendedChannels.length > 0) {
      setConfirmAutoJoinOpen(true)
      return
    }
    commitAllowWithoutOwnerToggle(checked)
  }

  if (prefsQuery.isLoading && !prefsQuery.data) {
    return (
      <div className="space-y-3 py-1">
        <Skeleton className="h-20 w-full rounded-xl" />
        <Skeleton className="h-20 w-full rounded-xl" />
        <Skeleton className="h-14 w-full rounded-xl" />
      </div>
    )
  }

  if (prefsQuery.isError && !prefsQuery.data) {
    return (
      <ConversationResolutionErrorFrame
        as="div"
        title={t("app.settings.botPrivacy.loadError")}
        retrying={prefsQuery.isFetching}
        onRetry={() => { void prefsQuery.refetch() }}
      />
    )
  }

  return (
    <>
      <ServerBotPrivacyView
        hideMyBots={hideMyBots}
        allowWithoutOwner={allowWithoutOwner}
        unattendedChannelCount={unattendedChannels.length}
        disabled={updatePrefs.isPending}
        onToggleHideMyBots={commitHideMyBotsToggle}
        onToggleAllowWithoutOwner={handleAllowWithoutOwnerToggle}
      />

      <ConfirmDialog
        open={confirmAutoJoinOpen}
        onOpenChange={setConfirmAutoJoinOpen}
        title={t("app.settings.botPrivacy.confirmTitle")}
        description={
          t(unattendedChannels.length === 1 ? "app.settings.botPrivacy.confirmDescOne" : "app.settings.botPrivacy.confirmDescMany", {
            count: unattendedChannels.length,
            channels: unattendedChannels.map((c) => `#${c.channelName} (${c.bots.map((b) => b.name).join(", ")})`).join(", "),
          })
        }
        confirmLabel={t("app.settings.botPrivacy.confirm")}
        onConfirm={() => {
          setConfirmAutoJoinOpen(false)
          commitAllowWithoutOwnerToggle(false)
        }}
      />
    </>
  )
}
