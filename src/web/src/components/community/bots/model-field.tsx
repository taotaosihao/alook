"use client"

import { useAtom, useCreateAtom } from "@tanstack/react-store";
import { useEffect, useId, useMemo } from "react"
import { Skeleton } from "@/components/ui/skeleton"
import {
  modelSelectState,
  modelNameFromSelect,
  MODEL_SELECT_DEFAULT,
  MODEL_SELECT_CUSTOM,
  requiresExplicitModel,
} from "@alook/shared"
import type { CommunityMachineRuntime } from "@alook/shared"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectSeparator,
} from "@/components/ui/select"
import { BotSelectMenuContent, BotSelectMenuItem } from "./bot-select-menu"
import { cn } from "@/lib/utils"
import { tid } from "@/lib/community/testids"
import { dshModelRoute } from "@/lib/community/bots/dsh-model-route"
import { runtimeLabel } from "@/lib/community/bots/runtime-label"
import { useT } from "@/lib/i18n"

/**
 * The picker keeps its OWN Select/custom-text state rather than deriving purely
 * from `value`, because "Custom… selected with an empty name" and "Default" both
 * map to a `null` stored value — only local state can tell them apart, so the
 * text input stays revealed after choosing Custom…. The state re-seeds from
 * props whenever `value`/`runtime` change externally (runtime switch, a
 * different bot opening), detected by comparing the incoming value against what
 * local state currently resolves to — so it never clobbers on its own echo.
 */
export function ModelField({
  runtime,
  value,
  onChange,
  disabled,
  error,
  discovery,
  menu,
}: {
  runtime: Pick<CommunityMachineRuntime, "id" | "reasoning"> | null
  value: string | null
  onChange: (v: string | null) => void
  disabled?: boolean
  error?: string
  menu?: { open: boolean; container: HTMLElement | null }
  discovery?: {
    isPending: boolean
    error: string | null
    onOpenChange: (open: boolean) => void
    retry: () => void
  }
}) {
  const t = useT()
  const hintId = useId()
  const required = requiresExplicitModel(runtime?.id)
  const models = useMemo(
    () => runtime?.reasoning?.models
      .filter((model) => model.id !== MODEL_SELECT_DEFAULT && model.id !== MODEL_SELECT_CUSTOM) ?? [],
    [runtime],
  )
  const modelIds = useMemo(() => models.map((model) => model.id), [models])
  const seed = useMemo(() => modelSelectState(modelIds, value), [modelIds, value])

  const [selectValue, setSelectValue] = useAtom(useCreateAtom(seed.selectValue))
  const [customName, setCustomName] = useAtom(useCreateAtom(seed.customName))
  const [filterQuery, setFilterQuery] = useAtom(useCreateAtom(""))
  const localChange = useCreateAtom<{ runtime: typeof runtime; value: string | null } | null>(null)

  // Re-seed whenever the selected machine/runtime snapshot or stored value
  // changes. This is required even when the stored string is unchanged: a
  // value can be a reported option on machine A and Custom… on machine B.
  useEffect(() => {
    const change = localChange.get()
    localChange.set(null)
    if (change && change.runtime === runtime && change.value === value) return
    setSelectValue(seed.selectValue)
    setCustomName(seed.customName)
    setFilterQuery("")
  }, [seed, runtime, value, localChange, setCustomName, setFilterQuery, setSelectValue])

  const isCustom = selectValue === MODEL_SELECT_CUSTOM
  const isDsh = runtime?.id === "dsh"
  const selectedRoute = dshModelRoute(runtime?.id, selectValue)
  const customSlash = customName.indexOf("/")
  const customProvider = customSlash >= 0 ? customName.slice(0, customSlash) : ""
  const customModel = customSlash >= 0 ? customName.slice(customSlash + 1) : customName
  const changeCustom = (name: string) => {
    setCustomName(name)
    const nextModel = modelNameFromSelect(MODEL_SELECT_CUSTOM, name)
    localChange.set({ runtime, value: nextModel })
    onChange(nextModel)
  }
  const defaultLabel = runtime ? t("people.bots.defaultAgentsOwnDefault", { agent: runtimeLabel(runtime.id) }) : t("people.bots.default")
  const placeholder = required ? t("people.bots.selectAModel") : defaultLabel
  const normalizedFilter = filterQuery.trim().toLowerCase()
  const filteredModels = normalizedFilter
    ? models.filter((model) => model.id.toLowerCase().includes(normalizedFilter)
      || model.displayName?.toLowerCase().includes(normalizedFilter))
    : models

  // Base UI resolves the collapsed-trigger label from `items` (value → label).
  // Without it, SelectValue renders the raw value — fine for catalog ids
  // (value === label) but leaks the `__default__` / `__custom__` sentinels.
  // Same pattern as runtime-select.tsx.
  const items = [
    ...(!required ? [{ value: MODEL_SELECT_DEFAULT, label: defaultLabel }] : []),
    { value: MODEL_SELECT_CUSTOM, label: t("people.bots.custom") },
    ...models.map((model) => ({
      value: model.id,
      label: dshModelRoute(runtime?.id, model.id)?.model ?? (model.displayName && model.displayName !== model.id
        ? `${model.id} — ${model.displayName}`
        : model.id),
    })),
  ]

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-xs text-muted-foreground">{required ? t("people.bots.modelRequired") : t("people.common.model")}</Label>
        {selectedRoute && <span className="text-xs text-muted-foreground">{t("people.bots.modelProvider")}: {selectedRoute.provider}</span>}
      </div>
      <Select
        open={menu ? menu.open && Boolean(menu.container) : undefined}
        modal={menu ? false : undefined}
        items={items}
        value={required && selectValue === MODEL_SELECT_DEFAULT ? null : selectValue}
        onValueChange={(next: string | null, details) => {
          if (details.reason === "none" && normalizedFilter && modelIds.includes(selectValue)) {
            details.cancel()
            return
          }
          // Base UI can emit `null` on clear — treat it as Default.
          const nextValue = next ?? MODEL_SELECT_DEFAULT
          setSelectValue(nextValue)
          // Custom… keeps the text field revealed even when empty (emits null
          // until something is typed); any other value maps through the helper.
          const nextModel = modelNameFromSelect(nextValue, customName)
          localChange.set({ runtime, value: nextModel })
          onChange(nextModel)
        }}
        onOpenChange={(open) => {
          discovery?.onOpenChange(open)
          if (!open) setFilterQuery("")
        }}
        disabled={disabled}
      >
        <SelectTrigger
          data-testid={tid.botModelSelect}
          aria-label={t("people.common.model")}
          aria-required={required}
          aria-describedby={required || error ? hintId : undefined}
          aria-invalid={Boolean(error)}
          aria-busy={discovery?.isPending || undefined}
          className="w-full data-[size=default]:h-11 sm:data-[size=default]:h-8"
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <BotSelectMenuContent
          portalContainer={menu?.container}
          finalFocus={menu ? false : undefined}
          alignItemWithTrigger={false}
          className={cn("flex flex-col overflow-y-hidden **:[[role=listbox]]:flex **:[[role=listbox]]:min-h-0 **:[[role=listbox]]:flex-col", menu && "max-h-none")}
        >
          {discovery?.isPending && (
            <div role="status" aria-label={t("people.bots.loadingModels2")} aria-busy="true" className="shrink-0 space-y-1 px-2 py-1.5">
              <span className="sr-only">{t("people.bots.loadingModels")}</span>
              {["w-32", "w-24", "w-28"].map((width, index) => (
                <div key={index} aria-hidden="true" className="flex h-8 items-center rounded-md px-1.5">
                  <Skeleton className={`h-3.5 ${width} rounded`} />
                </div>
              ))}
            </div>
          )}
          {discovery?.error && (
            <div className="flex shrink-0 items-center gap-2 px-2 py-2">
              <p role="alert" className="min-w-0 flex-1 text-xs text-destructive">{discovery.error}</p>
              <Button type="button" variant="ghost" size="sm" className="h-11 shrink-0 sm:h-8"
                onClick={(event) => { event.stopPropagation(); discovery.retry() }}>
                {t("pins.retry")}
              </Button>
            </div>
          )}
          {modelIds.length === 0 ? (
            <>
              {!required && <BotSelectMenuItem value={MODEL_SELECT_DEFAULT}>{defaultLabel}</BotSelectMenuItem>}
              <BotSelectMenuItem value={MODEL_SELECT_CUSTOM}>{t("people.bots.custom")}</BotSelectMenuItem>
            </>
          ) : (
            <>
              <div data-testid="bot-model-fixed-controls" className="shrink-0">
                <div className="p-1.5">
                  <Input
                    autoFocus={!menu}
                    data-testid="bot-model-filter-input"
                    value={filterQuery}
                    placeholder={t("people.bots.filterModels")}
                    aria-label={t("people.bots.filterModels2")}
                    onChange={(event) => setFilterQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        const highlighted = event.currentTarget
                          .closest('[role="listbox"]')
                          ?.querySelector<HTMLElement>("[data-highlighted]")
                        if (highlighted) {
                          event.preventDefault()
                          event.stopPropagation()
                          highlighted.click()
                        }
                        return
                      }
                      if (!["ArrowDown", "ArrowUp", "Escape", "Tab"].includes(event.key)) {
                        event.stopPropagation()
                      }
                    }}
                    className="h-10 font-mono sm:h-8"
                  />
                </div>
                {!required && <BotSelectMenuItem value={MODEL_SELECT_DEFAULT}>{defaultLabel}</BotSelectMenuItem>}
                <BotSelectMenuItem value={MODEL_SELECT_CUSTOM}>{t("people.bots.custom")}</BotSelectMenuItem>
                <SelectSeparator className="mx-1 my-1.5" />
              </div>
              <ScrollArea
                className="flex min-h-0 flex-col"
                viewportProps={{ "data-testid": "bot-model-probe-results" }}
                viewportClassName="min-h-0 max-h-[min(18rem,50dvh)] overflow-x-hidden overflow-y-auto"
              >
                {filteredModels.map((model) => {
                  const route = dshModelRoute(runtime?.id, model.id)
                  return <BotSelectMenuItem key={model.id} value={model.id}>
                    {route ? (
                      <div className="flex min-w-0 flex-col items-start gap-0.5">
                        <span className="max-w-full break-all whitespace-normal font-mono">{route.model}</span>
                        <span className="text-xs text-muted-foreground">{t("people.bots.modelProvider")}: {route.provider}</span>
                      </div>
                    ) : model.displayName && model.displayName !== model.id ? (
                      <div className="flex min-w-0 flex-col items-start gap-0.5">
                        <span>{model.displayName}</span>
                        <span className="max-w-full break-all whitespace-normal font-mono text-xs text-muted-foreground">
                          {model.id}
                        </span>
                      </div>
                    ) : (
                      <span className="font-mono">{model.id}</span>
                    )}
                  </BotSelectMenuItem>
                })}
                {normalizedFilter && filteredModels.length === 0 ? (
                  <p role="status" className="px-2 py-2 text-xs text-muted-foreground">
                    {t("people.bots.noMatchingModels")}
                  </p>
                ) : null}
              </ScrollArea>
            </>
          )}
        </BotSelectMenuContent>
      </Select>
      {isCustom && isDsh && (
        <Input
          data-testid="bot-model-provider-input"
          aria-label={t("people.bots.modelProvider")}
          value={customProvider}
          disabled={disabled}
          placeholder={t("people.bots.modelProvider")}
          onChange={(e) => changeCustom(e.target.value || customModel ? `${e.target.value}/${customModel}` : "")}
          className="h-11 font-mono sm:h-8"
        />
      )}
      {isCustom && (
        <Input
          data-testid="bot-model-custom-input"
          aria-label={t("people.bots.customModel")}
          aria-required={required}
          aria-describedby={required || error ? hintId : undefined}
          aria-invalid={Boolean(error)}
          value={isDsh ? customModel : customName}
          disabled={disabled}
          placeholder={isDsh ? t("people.common.model") : t("people.bots.eGProviderModelId")}
          onChange={(e) => changeCustom(isDsh
            ? (customProvider || e.target.value ? `${customProvider}/${e.target.value}` : "")
            : e.target.value)}
          className="h-11 font-mono sm:h-8"
        />
      )}
      {(required || error) && <p id={hintId} role={error ? "alert" : undefined} className={error ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{error ?? t("people.bots.chooseAModelBeforeSaving2")}</p>}
    </div>
  )
}
