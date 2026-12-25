"use client"

import { useAtom, useCreateAtom } from "@tanstack/react-store";

import { Button } from "@/components/ui/button"
import { onEnterSubmit } from "@/lib/ime"
import { useT } from "@/lib/i18n";
import { CreateDialogShell } from "./create-dialog-shell"
import { PrivateCategoryRow } from "../members/private-category-row"
import { Input } from "@/components/ui/input"

// Create Category dialog — name + private toggle (defaults to public). In a
// private category any member can create a channel, but each channel is visible
// only to its creator + invited members — admins get no visibility bypass. A
// public category's channels are visible to everyone.
export function CreateCategoryDialog({ onClose, onCreate, canTogglePrivate = true }: {
  onClose: () => void
  onCreate: (name: string, opts: { private: boolean }) => void
  canTogglePrivate?: boolean
}) {
  const t = useT()
  const [name, setName] = useAtom(useCreateAtom(""))
  const [isPrivate, setIsPrivate] = useAtom(useCreateAtom(false))
  const dirty = name.length > 0 || isPrivate
  const submit = () => {
    const trimmed = name.trim()
    if (!trimmed) return
    onCreate(trimmed, { private: isPrivate })
    onClose()
  }
  return (
    <CreateDialogShell
      dirty={dirty}
      onClose={onClose}
      title={t("app.settings.category.new")}
      footer={(requestClose) => (
        <>
          <Button variant="ghost" size="sm" onClick={requestClose}>{t("app.cancel")}</Button>
          <Button size="sm" onClick={submit} disabled={!name.trim()}>{t("app.settings.category.create")}</Button>
        </>
      )}
    >
      <div className="space-y-6 px-5 pb-5 pt-2">
        {/* Category name = hero: large inline title input. */}
        <Input variant="frameless"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={onEnterSubmit(submit)}
          placeholder={t("app.settings.category.placeholder")}
          autoFocus
          aria-label={t("app.settings.category.name")}
          className="w-full rounded-none border-0 border-b border-transparent bg-transparent p-0 text-[30px] font-medium leading-tight tracking-tight shadow-none outline-none placeholder:font-normal placeholder:text-muted-foreground/40 focus-visible:border-ring focus-visible:ring-0"
        />
        {canTogglePrivate && (
          <PrivateCategoryRow isPrivate={isPrivate} onToggle={setIsPrivate} />
        )}
      </div>
    </CreateDialogShell>
  )
}
