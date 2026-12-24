"use client"

import { useCallback, useId, useState, useSyncExternalStore, type SubmitEvent } from "react"
import { PinOff } from "lucide-react"
import { toast } from "sonner"
import { MessageExternalLink } from "@/components/community/messages/markdown/message-external-link"
import { ArrowUpRight, File, Plus } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { IconButton } from "@/components/ui/icon-button"
import { Input } from "@/components/ui/input"
import { registerAccountStorageResetListener } from "@/lib/account-storage-reset"
import { workbenchPagePinsStorageKey } from "@/lib/community/account-local-storage"
import { isSafeExternalHttpUrl } from "@/lib/community/media/open-artifact-policy"
import { isAllowedExternalLinkUrl } from "@/lib/external-link"

const MAX_PAGE_NAME_LENGTH = 100
const MAX_PAGE_URL_LENGTH = 4096

type PagePin = { title: string; url: string }
type PinFormError = { field?: "title" | "url"; message: string }

function normalizePagePinUrl(value: string): string | null {
  const href = value.trim()
  if (href.length > MAX_PAGE_URL_LENGTH || !/^https:\/\/[^/?#\\\s]/i.test(href) || href.includes("\\")) return null
  if (!isAllowedExternalLinkUrl(href)) return null
  const url = isSafeExternalHttpUrl(href)
  return url && url.length <= MAX_PAGE_URL_LENGTH ? url : null
}

function readPagePins(raw: string | null): PagePin[] {
  if (!raw) return []
  let entries: unknown
  try { entries = JSON.parse(raw) } catch { return [] }
  if (!Array.isArray(entries)) return []

  const pins = new Map<string, PagePin>()
  for (const entry of entries as unknown[]) {
    if (typeof entry !== "object" || !entry || !("title" in entry) || !("url" in entry)) continue
    if (typeof entry.title !== "string" || typeof entry.url !== "string") continue
    const title = entry.title.trim()
    const url = normalizePagePinUrl(entry.url)
    if (title && title.length <= MAX_PAGE_NAME_LENGTH && url) pins.set(url, { title, url })
  }
  return [...pins.values()]
}

function updatePagePins(key: string, update: (pins: PagePin[]) => PagePin[]): boolean {
  try {
    const storage = window.localStorage
    const next = update(readPagePins(storage.getItem(key)))
    storage.setItem(key, JSON.stringify(next))
  } catch {
    return false
  }
  window.dispatchEvent(new StorageEvent("storage", { key }))
  return true
}

function PagePins({ ownerUserId }: { ownerUserId: string }) {
  const key = workbenchPagePinsStorageKey(ownerUserId)
  const formId = useId()
  const [open, setOpen] = useState(false)
  const [formError, setFormError] = useState<PinFormError | null>(null)
  const subscribe = useCallback((notify: () => void) => {
    const changed = (event: StorageEvent) => { if (event.key === key || event.key === null) notify() }
    window.addEventListener("storage", changed)
    const unregister = registerAccountStorageResetListener(notify)
    return () => {
      window.removeEventListener("storage", changed)
      unregister()
    }
  }, [key])
  const raw = useSyncExternalStore(subscribe, () => {
    try { return window.localStorage.getItem(key) } catch { return null }
  }, () => null)
  const pins = readPagePins(raw)

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const title = String(data.get("title") ?? "").trim()
    if (!title || title.length > MAX_PAGE_NAME_LENGTH) {
      setFormError({ field: "title", message: `Enter a name up to ${MAX_PAGE_NAME_LENGTH} characters.` })
      return
    }
    const url = normalizePagePinUrl(String(data.get("url") ?? ""))
    if (!url) {
      setFormError({ field: "url", message: "Enter a valid HTTPS Page share link." })
      return
    }
    if (!updatePagePins(key, current => [...current.filter(pin => pin.url !== url), { title, url }])) {
      setFormError({ message: "Couldn't save this Page. Check your browser’s storage settings and try again." })
      return
    }
    setOpen(false)
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Dialog open={open} onOpenChange={next => { setFormError(null); setOpen(next) }}>
        <DialogTrigger render={<Button type="button" variant="outline" className="h-11 self-start px-4 max-sm:after:inset-y-0 sm:h-9" />}>
          <Plus aria-hidden="true" />
          Pin Page
        </DialogTrigger>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Pin Page</DialogTitle>
            <DialogDescription>Use a Page’s HTTPS share link. Pins are saved on this device.</DialogDescription>
          </DialogHeader>
          <form noValidate onSubmit={submit} className="flex min-w-0 flex-col gap-4">
            <Field>
              <FieldLabel htmlFor={`${formId}-title`}>Name</FieldLabel>
              <Input id={`${formId}-title`} name="title" required maxLength={MAX_PAGE_NAME_LENGTH} autoComplete="off"
                aria-invalid={formError?.field === "title" || undefined}
                aria-describedby={formError?.field === "title" ? `${formId}-error` : undefined}
                className="h-11 sm:h-9" />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${formId}-url`}>Page link</FieldLabel>
              <Input id={`${formId}-url`} name="url" type="url" required autoComplete="off"
                placeholder="https://"
                aria-invalid={formError?.field === "url" || undefined}
                aria-describedby={formError?.field === "url" ? `${formId}-error` : undefined}
                className="h-11 sm:h-9" />
            </Field>
            {formError && <FieldError id={`${formId}-error`}>{formError.message}</FieldError>}
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" className="h-11 max-sm:after:inset-y-0 sm:h-9" />}>
                Cancel
              </DialogClose>
              <Button type="submit" className="h-11 max-sm:after:inset-y-0 sm:h-9">Pin Page</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {pins.length === 0 ? (
        <p className="flex min-h-11 items-center text-sm text-muted-foreground">Pin a Page share link to keep it handy.</p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {pins.map(pin => (
            <li key={pin.url} className="flex min-w-0 items-center gap-2 px-2 py-1">
              <MessageExternalLink href={pin.url} target="_blank" rel="noopener noreferrer" title={pin.url}
                className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 outline-none hover:bg-control-ghost-hover focus-visible:ring-2 focus-visible:ring-ring">
                <File className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{pin.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">{new URL(pin.url).host}</span>
                </span>
                <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </MessageExternalLink>
              <IconButton type="button" variant="ghost" size="icon-lg" tooltip="Unpin Page" aria-label={`Unpin ${pin.title}`}
                className="size-11 text-muted-foreground max-sm:after:inset-y-0 sm:size-9"
                onClick={() => {
                  if (!updatePagePins(key, current => current.filter(page => page.url !== pin.url))) {
                    toast.error("Couldn't unpin this Page. Try again.")
                  }
                }}>
                <PinOff aria-hidden="true" />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function WorkbenchPages({ ownerUserId }: { ownerUserId: string }) {
  return ownerUserId ? <PagePins key={ownerUserId} ownerUserId={ownerUserId} /> : null
}
