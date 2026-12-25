"use client"

import { IconButton } from "@/components/ui/icon-button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Dices } from "@/components/icons/lucide"
import { AutoResizeTextarea } from "@/components/ui/auto-resize-textarea"
import { tid } from "@/lib/community/testids"
import { useT } from "@/lib/i18n"
import type { AvatarDraft } from "@/components/avatar"
import { BotAvatarPickerDialog } from "@/components/avatar/bot-avatar-picker-dialog"
import {
  COMMUNITY_BOT_NAME_MAX,
  COMMUNITY_BOT_DESCRIPTION_MAX,
} from "@alook/shared"

/**
 * Shared Name/Description/Avatar block for the bot create and edit sheets —
 * the frameless treatment mirrors `agent-form-fields.tsx`'s `GeneralFields`
 * (large borderless name input, auto-growing borderless description) so a
 * bot's identity fields read the same way an agent's do, instead of the two
 * bot forms drifting from each other with their own one-off `Input`/`Textarea`
 * styling.
 */
export function BotFormFields({
  avatarDraft,
  onAvatarChange,
  name,
  setName,
  onShuffle,
  description,
  setDescription,
  nameError,
}: {
  avatarDraft: AvatarDraft
  onAvatarChange: (draft: AvatarDraft) => void
  name: string
  setName: (v: string) => void
  onShuffle: () => void
  description: string
  setDescription: (v: string) => void
  nameError?: string
}) {
  const t = useT()
  return (
    <div className="flex flex-col gap-1">
      <div className="flex justify-center pb-3">
        <BotAvatarPickerDialog
          image={avatarDraft.kind === "procedural" ? avatarDraft.image : avatarDraft.previewUrl}
          onChange={onAvatarChange}
        />
      </div>

      {/* Name — large frameless input, matching #agent-name */}
      <div>
        <div className="relative">
          <Input variant="frameless"
            id="bot-name"
            value={name}
            maxLength={COMMUNITY_BOT_NAME_MAX}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("people.bots.nameYourBot")}
            autoFocus
            aria-invalid={Boolean(nameError)}
            aria-describedby={nameError ? "bot-name-error" : undefined}
            className="w-full border-0 bg-transparent px-0 py-1 text-2xl font-medium leading-[1.2] tracking-tight shadow-none outline-none placeholder:text-muted-foreground/40 placeholder:font-normal focus-visible:ring-0"
          />
          <IconButton variant="ghost" size="icon"
            type="button"
            onClick={onShuffle}
            tooltip={t("people.bots.randomizeName")}
            className="absolute inset-y-0 right-0 my-auto size-8 rounded text-muted-foreground/50 transition-colors hover:bg-accent hover:text-foreground"
          >
            <Dices className="size-4" />
          </IconButton>
        </div>
        {nameError && (
          <p id="bot-name-error" className="mt-1 text-xs text-destructive">
            {nameError}
          </p>
        )}
      </div>

      {/* Description — frameless, auto-growing with subtle hover/focus surface */}
      <AutoResizeTextarea
        id="bot-description"
        value={description}
        maxLength={COMMUNITY_BOT_DESCRIPTION_MAX}
        onChange={(e) => setDescription(e.target.value)}
        placeholder={t("people.bots.whatIsThisBotFor")}
        rows={1}
        className="-mx-1.5 w-[calc(100%+0.75rem)] rounded-md border-0 bg-transparent px-1.5 py-1 text-sm text-foreground shadow-none outline-none transition-colors placeholder:text-muted-foreground/60 hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-0"
      />
    </div>
  )
}

export function BotRemoteMachinesField({
  checked,
  onCheckedChange,
  disabled = false,
}: {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
}) {
  const t = useT()
  return (
    <div className="flex items-start justify-between gap-3 border-t border-border/60 pt-4">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="text-sm font-medium text-foreground">{t("bots.remoteTitle")}</div>
        <p className="text-xs leading-snug text-muted-foreground">
          {t("bots.remoteDesc")}
        </p>
      </div>
      <Switch
        data-testid={tid.botAllowRemoteMachinesSwitch}
        aria-label={t("bots.remoteTitle")}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </div>
  )
}

export function BotAllowedDevicesField({
  machines,
  selectedIds,
  onChange,
  disabled = false,
}: {
  machines: Array<{ id: string; displayName: string; hostname: string; platform: string; status?: string }>
  selectedIds: string[]
  onChange: (next: string[]) => void
  disabled?: boolean
}) {
  const t = useT()
  const selected = new Set(selectedIds)
  // Only Android phones accept direct control; the setting has no effect on other machines.
  const phones = machines.filter((machine) => machine.platform === "android")
  if (phones.length === 0) return null
  function toggle(id: string) {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    onChange(Array.from(next))
  }
  return (
    <div className="space-y-2 border-t border-border/60 pt-4">
      <div className="space-y-1">
        <div className="text-sm font-medium text-foreground">{t("bots.phonesTitle")}</div>
        <p className="text-xs leading-snug text-muted-foreground">
          {t("bots.phonesDesc")}
        </p>
      </div>
        <div className="flex flex-col gap-2">
          {phones.map((machine) => {
            const label = machine.displayName || machine.hostname || machine.id
            const isSelected = selected.has(machine.id)
            const online = machine.status === "online"
            return (
              <label
                key={machine.id}
                className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-border/60 px-3 py-2 text-sm transition-colors hover:bg-muted/40"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-foreground">{label}</div>
                  <div className="text-xs text-muted-foreground">
                    {t(online ? "machines.online" : "machines.offline")}
                  </div>
                </div>
                <Switch
                  aria-label={t("bots.phoneAria", { name: label })}
                  checked={isSelected}
                  disabled={disabled}
                  onCheckedChange={() => toggle(machine.id)}
                />
              </label>
            )
          })}
        </div>
    </div>
  )
}
