"use client"

import { Phone } from "lucide-react"
import { CallMenu } from "@/components/community/calls/call-menu"
import { usePhoneTools } from "@/lib/community/phone-tools"
import { useCallback, useMemo, useState } from "react"
import { NOTES_HREF } from "@/lib/community/navigation/machine-tools"
import { startAnalyticsTimer } from "@/lib/analytics-foundation"
import { useCommunityRuntime } from "@/stores/community/runtime"
import { dmHref, resolveCommunityModulePlan, workThreadHref, workThreadsHref } from "@/lib/community/navigation/community-route"
import { clearLastWorkThreadId, setLastWorkThreadId } from "@/lib/community/navigation/last-work-thread"
import { DmSidebar } from "@/components/community/channels/dm/dm-sidebar"
import { DmFollowingBotsProvider } from "@/components/community/channels/channel-following-bots"
import { CreateBotSheet } from "@/components/community/bots/create-bot-sheet"
import { CreateGroupDmDialog } from "@/components/community/channels/dm/create-group-dm-dialog"
import { WorkThreadsSidebar } from "@/components/community/work/work-threads-sidebar"
import { useDms } from "@/hooks/community/use-dms"
import { usePinDm } from "@/hooks/community/mutations/dm"
import { useFriends, useFriendsPresence } from "@/hooks/community/use-friends"
import { useInboxUnreads } from "@/hooks/community/use-inbox"
import { useRouteChannelProjection } from "@/lib/community-db/projections"
import type { DM } from "@/lib/community/models/people"
import { toastApiError } from "@/lib/api/client"
import { useT } from "@/lib/i18n"

export function MeSidebar({ pathname, tab, routeCommitted }: { pathname: string; tab?: string | null; routeCommitted: boolean }) {
  usePhoneTools()
  const communityRuntime = useCommunityRuntime()
  const main = resolveCommunityModulePlan(pathname).main
  const routeThreadId = main.kind === "work-thread" ? main.channelId : null
  const routeIsThreads = main.kind === "work-threads" || main.kind === "work-thread"

  const enterWorkThread = useCallback((id: string) => {
    communityRuntime.ui.actions.setCurrentChannelId(null)
    communityRuntime.ui.get().uiHandlers.navigatePath?.(workThreadHref(id))
  }, [communityRuntime.ui])

  const handleDeletedActiveThread = useCallback((nextChannelId: string | null) => {
    if (nextChannelId) setLastWorkThreadId(nextChannelId)
    else clearLastWorkThreadId()
    communityRuntime.ui.actions.setCurrentChannelId(null)
    const targetHref = nextChannelId ? workThreadHref(nextChannelId) : workThreadsHref()
    const handlers = communityRuntime.ui.get().uiHandlers
    if (handlers.replacePath) handlers.replacePath(targetHref)
    else handlers.navigatePath?.(targetHref)
  }, [communityRuntime.ui])

  const onShowMachines = useCallback(() => {
    communityRuntime.ui.actions.setCurrentChannelId(null)
    communityRuntime.ui.get().uiHandlers.navigatePath?.("/c/me/machines")
  }, [communityRuntime.ui])

  if (routeIsThreads) {
    return (
      <WorkThreadsSidebar
        activeChannelId={routeThreadId}
        onSelectThread={enterWorkThread}
        onDeletedActiveThread={handleDeletedActiveThread}
        onOpenMachines={onShowMachines}
      />
    )
  }

  return (
    <MeDmSidebar
      pathname={pathname}
      tab={tab}
      routeCommitted={routeCommitted}
      routeDmId={main.kind === "dm" ? main.dmId : null}
      onShowMachines={onShowMachines}
    />
  )
}

function MeDmSidebar({
  pathname,
  tab,
  routeCommitted,
  routeDmId,
  onShowMachines,
}: {
  pathname: string
  tab?: string | null
  routeCommitted: boolean
  routeDmId: string | null
  onShowMachines: () => void
}) {
  const t = useT()
  const communityRuntime = useCommunityRuntime()
  const {
    dms,
    isDisplayReady,
    isInitialError: initialError,
    isFetching,
    refetch,
  } = useDms()
  const { blocked } = useFriends({ enabled: false })
  const dmsLoading = !isDisplayReady && !initialError
  const friendRequestCount = useInboxUnreads().friendRequests.length
  const routeChannel = useRouteChannelProjection(routeDmId)
  const currentChannelId = routeChannel?.serverId === null && routeChannel.parentChannelId
    ? routeChannel.parentChannelId
    : routeDmId

  useFriendsPresence(routeCommitted)

  const machinesActive = pathname === "/c/me/machines"
  const privacyActive = pathname === "/c/me/privacy"
  const notesActive = pathname === "/c/me/schedule" && tab === "notes"
  const scheduleActive = pathname === "/c/me/schedule" && !notesActive
  const botsActive = pathname === "/c/me/bots"
  const friendsActive = pathname === "/c/me/friends"

  const enterDm = useCallback((id: string) => {
    const href = dmHref(id)
    if (pathname !== href) startAnalyticsTimer("nav", "channel.switch", { surface: "dm" })
    communityRuntime.ui.get().uiHandlers.navigatePath?.(href)
  }, [communityRuntime.ui, pathname])

  const onShowFriends = useCallback(() => {
    communityRuntime.ui.actions.setCurrentChannelId(null)
    communityRuntime.ui.get().uiHandlers.navigatePath?.("/c/me/friends")
  }, [communityRuntime.ui])

  const onNewFriend = useCallback(() => {
    communityRuntime.ui.actions.setCurrentChannelId(null)
    communityRuntime.ui.get().uiHandlers.navigatePath?.("/c/me/friends?tab=new")
  }, [communityRuntime.ui])

  const onShowBots = useCallback(() => {
    communityRuntime.ui.actions.setCurrentChannelId(null)
    communityRuntime.ui.get().uiHandlers.navigatePath?.("/c/me/bots")
  }, [communityRuntime.ui])

  const onShowPrivacy = useCallback(() => {
    communityRuntime.ui.actions.setCurrentChannelId(null)
    communityRuntime.ui.get().uiHandlers.navigatePath?.("/c/me/privacy")
  }, [communityRuntime.ui])

  const onShowSchedule = useCallback(() => {
    communityRuntime.ui.actions.setCurrentChannelId(null)
    communityRuntime.ui.get().uiHandlers.navigatePath?.("/c/me/schedule")
  }, [communityRuntime.ui])

  const onShowNotes = useCallback(() => {
    communityRuntime.ui.actions.setCurrentChannelId(null)
    communityRuntime.ui.get().uiHandlers.navigatePath?.(NOTES_HREF)
  }, [communityRuntime.ui])

  const blockedUserIds = useMemo(
    () => new Set(blocked.map((b) => b.userId ?? b.id)),
    [blocked],
  )

  const [createGroupOpen, setCreateGroupOpen] = useState(false)
  const [createBotOpen, setCreateBotOpen] = useState(false)
  const pinDm = usePinDm()
  const handleTogglePinDm = useCallback((dm: DM) => {
    const nextPinned = !dm.pinnedAt
    pinDm.mutate(
      { channelId: dm.id, pinned: nextPinned },
      { onError: (error) => toastApiError(error, nextPinned ? t("app.dm.pinError") : t("app.dm.unpinError")) },
    )
  }, [pinDm, t])
  const retryDms = useCallback(() => { void refetch({ cancelRefetch: false }) }, [refetch])
  const openCreateGroup = useCallback(() => setCreateGroupOpen(true), [])
  const openCreateBot = useCallback(() => setCreateBotOpen(true), [])

  return (
    <DmFollowingBotsProvider enabled={routeCommitted && isDisplayReady && dms.length > 0}>
      <DmSidebar
      calls={<CallMenu align="start" trigger={<button type="button" className="flex h-9 w-full items-center gap-3 rounded-md px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"><span className="flex size-8 shrink-0 items-center justify-center"><Phone className="size-5" /></span>{t("call.title")}</button>} />}
        dms={dms}
        activeDm={currentChannelId}
        blockedUserIds={blockedUserIds}
        loading={dmsLoading}
        loadError={initialError ? { retrying: isFetching, onRetry: retryDms } : undefined}
        onPickDm={enterDm}
        onTogglePinDm={handleTogglePinDm}
        onCreateGroupDm={openCreateGroup}
        onNewFriend={onNewFriend}
        onNewBot={openCreateBot}
        onShowFriends={onShowFriends}
        friendRequestCount={friendRequestCount}
        onShowMachines={onShowMachines}
        onShowBots={onShowBots}
        onShowPrivacy={onShowPrivacy}
        onShowSchedule={onShowSchedule}
        onShowNotes={onShowNotes}
        privacyActive={privacyActive}
        scheduleActive={scheduleActive}
        notesActive={notesActive}
        friendsActive={friendsActive}
        machinesActive={machinesActive}
        botsActive={botsActive}
      />
      {createGroupOpen && (
        <CreateGroupDmDialog
          open
          onOpenChange={setCreateGroupOpen}
          onCreated={(conversation) => enterDm(conversation.id)}
        />
      )}
      {createBotOpen && (
        <CreateBotSheet
          open
          onOpenChange={setCreateBotOpen}
        />
      )}
    </DmFollowingBotsProvider>
  )
}
