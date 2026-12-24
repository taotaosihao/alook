"use client"

import { ChevronLeft } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useT } from "@/lib/i18n"

export type ScheduleSection = "calendar" | "todos"

const SCHEDULE_SECTIONS_BAR_CLASS = "flex h-12 shrink-0 items-center gap-2 border-b border-border/55 bg-background px-4 sm:px-6"

export function ScheduleSections({ section, onSectionChange, onBack }: {
  section: ScheduleSection
  onSectionChange: (section: ScheduleSection) => void
  onBack: () => void
}) {
  const t = useT()
  return (
    <div className={SCHEDULE_SECTIONS_BAR_CLASS}>
      <Button type="button" variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground hover:text-foreground sm:hidden" aria-label={t("schedule.back")} onClick={onBack}>
        <ChevronLeft className="size-5" />
      </Button>
      <Tabs value={section} onValueChange={(next) => { if ((next === "calendar" || next === "todos") && next !== section) onSectionChange(next) }}>
        <TabsList aria-label={t("schedule.sectionsAria")}>
          <TabsTrigger value="calendar">{t("schedule.calendar")}</TabsTrigger>
          <TabsTrigger value="todos">{t("todos.title")}</TabsTrigger>
        </TabsList>
      </Tabs>
    </div>
  )
}

export function ScheduleSectionsSkeleton({ reserveBackSlot }: { reserveBackSlot: boolean }) {
  return (
    <div aria-hidden className={SCHEDULE_SECTIONS_BAR_CLASS}>
      {reserveBackSlot ? <Skeleton data-slot="loading-back-placeholder" className="size-7 shrink-0 rounded-md sm:hidden" /> : null}
      <Skeleton className="h-8 w-36 rounded-lg" />
    </div>
  )
}
