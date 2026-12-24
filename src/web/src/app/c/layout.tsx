import "@/app/community-utilities.css"
import "@/components/brand/technostalgia-community.css"
import { I18nProvider } from "@/lib/i18n"
import { Suspense } from "react"
import type { Metadata, Viewport } from "next"
import { CommunityLayoutClient } from "./community-layout-client"
import { CommunityAccountPendingFrame } from "@/components/community/shell/community-account-pending-frame"
import { communityViewport } from "@/lib/seo/site-metadata"

export const viewport: Viewport = communityViewport
export const metadata: Metadata = { robots: { index: false, follow: false } }

export default function CommunityLayout() {
  return <div className="contents" data-community-shell="public" data-alook="community-shell">
    <Suspense fallback={<CommunityAccountPendingFrame pathname="/c" />}>
      <I18nProvider><CommunityLayoutClient /></I18nProvider>
    </Suspense>
  </div>
}
