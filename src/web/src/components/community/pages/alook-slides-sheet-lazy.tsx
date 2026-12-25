"use client"

import { PageLoadingOverlay } from "@/components/community/pages/page-loading-overlay"
import { createPreloadableLazy } from "@/lib/preloadable-lazy"
import { tid } from "@/lib/community/testids"
import { translate } from "@/lib/i18n"

const alookSlidesSheetSurfaceLazy = createPreloadableLazy(
  () => import("./alook-slides-sheet-body").then((mod) => mod.AlookSlidesSheetSurface),
  () => <PageLoadingOverlay compact label={translate("chat.page.openingSlides")} testId={tid.openArtifactStatus} />,
)

export const LazyAlookSlidesSheetSurface = alookSlidesSheetSurfaceLazy.Component
export const preloadAlookSlidesSheetSurface = alookSlidesSheetSurfaceLazy.preload
