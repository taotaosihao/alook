"use client"

import { useMemo, useState } from "react"
import { Bell, KeyRound, MessageSquareLock, Search, Shield } from "@/components/icons/lucide"
import type {
  ServerDefaultNotificationLevel,
  ServerPolicyScope,
} from "@alook/shared"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { tid } from "@/lib/community/testids"
import type { Member } from "@/lib/community/models/people"
import { useT, type MessageKey } from "@/lib/i18n"
import { Avatar } from "../community-avatar"
import { HiddenBotBadge } from "../members/hidden-bot-badge"

type TrustTab = "access" | "notifications" | "ownership"

const POLICY_OPTIONS: ReadonlyArray<{
  value: ServerPolicyScope
  labelKey: MessageKey
  inviteHintKey: MessageKey
  privateChannelHintKey: MessageKey
}> = [
  {
    value: "everyone",
    labelKey: "app.settings.trust.everyone",
    inviteHintKey: "app.settings.trust.everyoneInvite",
    privateChannelHintKey: "app.settings.trust.everyonePrivate",
  },
  {
    value: "admins_only",
    labelKey: "app.settings.trust.admins",
    inviteHintKey: "app.settings.trust.adminsInvite",
    privateChannelHintKey: "app.settings.trust.adminsPrivate",
  },
]

const DEFAULT_NOTIFICATION_OPTIONS: ReadonlyArray<{
  value: ServerDefaultNotificationLevel
  labelKey: MessageKey
  hintKey: MessageKey
}> = [
  {
    value: "all",
    labelKey: "app.notif.all",
    hintKey: "app.settings.trust.allHint",
  },
  {
    value: "mentions",
    labelKey: "app.notif.mentions",
    hintKey: "app.settings.trust.mentionsHint",
  },
]

function PolicyRadioSection<T extends string>({
  title,
  description,
  value,
  disabled,
  options,
  onValueChange,
}: {
  title: string
  description: string
  value: T
  disabled: boolean
  options: ReadonlyArray<{ value: T; label: string; hint: string }>
  onValueChange: (value: string) => void
}) {
  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
      </div>
      <RadioGroup value={value} aria-label={title} onValueChange={onValueChange}>
        {options.map((option) => (
          <FieldLabel
            key={option.value}
            data-selected={value === option.value || undefined}
            className="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-lg border p-3 text-left transition-colors hover:bg-accent/40 has-data-disabled:pointer-events-none has-data-disabled:opacity-50"
          >
            <RadioGroupItem value={option.value} disabled={disabled} />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{option.label}</div>
              <div className="text-xs leading-relaxed text-muted-foreground">{option.hint}</div>
            </div>
          </FieldLabel>
        ))}
      </RadioGroup>
    </section>
  )
}

export function ServerSettingsTrust({
  serverName,
  isOwner,
  currentUserId,
  invitePolicy = "everyone",
  privateChannelCreatePolicy = "everyone",
  defaultNotificationLevel = "all",
  members,
  hiddenBotIds,
  onSearchMembers,
  savingPolicy = false,
  transferPending = false,
  onUpdatePolicies,
  onTransferOwnership,
}: {
  serverName: string
  isOwner: boolean
  currentUserId?: string
  invitePolicy?: ServerPolicyScope
  privateChannelCreatePolicy?: ServerPolicyScope
  defaultNotificationLevel?: ServerDefaultNotificationLevel
  members: Member[]
  hiddenBotIds?: ReadonlySet<string>
  onSearchMembers?: (q: string) => void
  savingPolicy?: boolean
  transferPending?: boolean
  onUpdatePolicies?: (patch: {
    invitePolicy?: ServerPolicyScope
    privateChannelCreatePolicy?: ServerPolicyScope
    defaultNotificationLevel?: ServerDefaultNotificationLevel
  }) => void
  onTransferOwnership?: (targetUserId: string, targetName: string) => void
}) {
  const t = useT()
  const [activeTab, setActiveTab] = useState<TrustTab>("access")
  const [searchQuery, setSearchQuery] = useState("")
  const [transferTarget, setTransferTarget] = useState<Member | null>(null)

  const currentOwner = useMemo(
    () => members.find((member) => member.role === "owner") ?? null,
    [members],
  )

  const transferCandidates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return members.filter((member) => {
      if (member.userId === currentUserId || member.role === "owner") return false
      if (member.kind === "bot") return false
      if (!q) return true
      return member.name.toLowerCase().includes(q)
    })
  }, [members, currentUserId, searchQuery])

  return (
    <div data-testid={tid.serverTrustPanel} className="w-full space-y-6">
      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as TrustTab)}
        className="w-full gap-6"
      >
        <TabsList className="grid w-full grid-cols-3 p-1 group-data-horizontal/tabs:h-11 sm:group-data-horizontal/tabs:h-9">
          <TabsTrigger
            value="access"
            data-testid={tid.serverTrustTabAccess}
            className="min-w-0 gap-1.5 text-xs sm:text-sm"
          >
            <Shield className="size-3.5 shrink-0" />
            <span className="truncate">{t("app.settings.trust.access")}</span>
          </TabsTrigger>
          <TabsTrigger
            value="notifications"
            data-testid={tid.serverTrustTabNotifications}
            className="min-w-0 gap-1.5 text-xs sm:text-sm"
          >
            <Bell className="size-3.5 shrink-0" />
            <span className="truncate">{t("app.settings.trust.alerts")}</span>
          </TabsTrigger>
          <TabsTrigger
            value="ownership"
            data-testid={tid.serverTrustTabOwnership}
            className="min-w-0 gap-1.5 text-xs sm:text-sm"
          >
            <KeyRound className="size-3.5 shrink-0" />
            <span className="truncate">{t("app.role.owner")}</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="access" className="space-y-8 outline-none">
          <PolicyRadioSection
            title={t("app.settings.trust.whoInvite")}
            description={t("app.settings.trust.inviteDesc", { server: serverName || t("app.thisServer") })}
            value={invitePolicy}
            disabled={!onUpdatePolicies || savingPolicy}
            options={POLICY_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey), hint: t(o.inviteHintKey) }))}
            onValueChange={(value) => {
              if (value === "everyone" || value === "admins_only") onUpdatePolicies?.({ invitePolicy: value })
            }}
          />

          <PolicyRadioSection
            title={t("app.settings.trust.whoPrivate")}
            description={t("app.settings.trust.whoPrivateDesc")}
            value={privateChannelCreatePolicy}
            disabled={!onUpdatePolicies || savingPolicy}
            options={POLICY_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey), hint: t(o.privateChannelHintKey) }))}
            onValueChange={(value) => {
              if (value === "everyone" || value === "admins_only") onUpdatePolicies?.({ privateChannelCreatePolicy: value })
            }}
          />

          <Card size="sm" className="bg-muted/35">
            <CardContent className="flex items-start gap-3">
              <MessageSquareLock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 space-y-1">
                <div className="text-sm font-medium text-foreground">{t("app.settings.trust.stayPrivate")}</div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("app.settings.trust.stayPrivateDesc")}
                </p>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="notifications" className="space-y-6 outline-none">
          <PolicyRadioSection
            title={t("app.settings.trust.defaultNotif")}
            description={t("app.settings.trust.notifDesc", { server: serverName || t("app.thisServer") })}
            value={defaultNotificationLevel}
            disabled={!onUpdatePolicies || savingPolicy}
            options={DEFAULT_NOTIFICATION_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey), hint: t(o.hintKey) }))}
            onValueChange={(value) => {
              if (value === "all" || value === "mentions") onUpdatePolicies?.({ defaultNotificationLevel: value })
            }}
          />

          <Card size="sm" className="bg-muted/35">
            <CardContent className="text-xs leading-relaxed text-muted-foreground">
              {t("app.settings.trust.appliesNote")}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="ownership" className="space-y-6 outline-none">
          <section className="space-y-3">
            <h3 className="text-sm font-medium text-foreground">{t("app.settings.trust.currentOwner")}</h3>
            <Card size="sm">
              <CardContent className="flex items-center gap-3">
                {currentOwner ? (
                  <>
                    <Avatar
                      label={currentOwner.avatar}
                      seed={currentOwner.userId}
                      size={32}
                      ringColor="var(--card)"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-foreground">
                        {currentOwner.name}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {t("app.settings.trust.fullControl")}
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="min-w-0 flex-1 text-sm text-muted-foreground">
                    {t("app.settings.trust.serverOwner")}
                  </div>
                )}
                <Badge variant="secondary" className="shrink-0 gap-1">
                  <KeyRound className="size-3" /> {t("app.role.owner")}
                </Badge>
              </CardContent>
            </Card>
          </section>

          {isOwner ? (
            <section className="space-y-3">
              <div className="space-y-1">
                <h3 className="text-sm font-medium text-foreground">{t("app.settings.trust.transfer")}</h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("app.settings.trust.transferDesc")}
                </p>
              </div>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={searchQuery}
                  onChange={(event) => {
                    const next = event.target.value
                    setSearchQuery(next)
                    onSearchMembers?.(next)
                  }}
                  placeholder={t("app.settings.trust.search")}
                  aria-label={t("app.settings.trust.search")}
                  className="h-11 pl-8 sm:h-9"
                />
              </div>
              <ScrollArea className="max-h-60 rounded-lg border border-border/60">
                <div className="space-y-1 p-1.5">
                  {transferCandidates.length === 0 ? (
                    <div className="px-3 py-6 text-center text-xs text-muted-foreground">
                      {searchQuery.trim()
                        ? t("app.settings.trust.noMatch")
                        : t("app.settings.trust.inviteFirst")}
                    </div>
                  ) : (
                    transferCandidates.map((member) => (
                      <div
                        key={member.userId}
                        className="flex items-center gap-3 rounded-md px-2 py-2 transition-colors hover:bg-accent/40"
                      >
                        <Avatar
                          label={member.avatar}
                          seed={member.userId}
                          size={32}
                          ringColor="var(--background)"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="min-w-0 truncate text-sm font-medium text-foreground">
                              {member.name}
                            </span>
                            {hiddenBotIds?.has(member.userId) && <HiddenBotBadge userId={member.userId} />}
                          </div>
                          <div className="text-xs capitalize text-muted-foreground">
                            {member.role}
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="min-h-9 shrink-0"
                          disabled={!onTransferOwnership || transferPending}
                          onClick={() => setTransferTarget(member)}
                        >
                          {t("app.settings.trust.transferButton")}
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              </ScrollArea>
            </section>
          ) : (
            <Card size="sm" className="bg-muted/35">
              <CardContent className="text-xs leading-relaxed text-muted-foreground">
                {t("app.settings.trust.ownerOnly")}
              </CardContent>
            </Card>
          )}
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={transferTarget !== null}
        onOpenChange={(open) => { if (!open) setTransferTarget(null) }}
        title={t("app.settings.trust.transferTitle", { name: transferTarget?.name ?? t("app.thisMember") })}
        description={t("app.settings.trust.transferConfirmDesc", { server: serverName, name: transferTarget?.name ?? t("app.thisMember") })}
        confirmLabel={t("app.settings.trust.transfer")}
        confirmVariant="destructive"
        onConfirm={() => {
          if (transferTarget) {
            onTransferOwnership?.(transferTarget.userId, transferTarget.name)
          }
          setTransferTarget(null)
        }}
      />
    </div>
  )
}
