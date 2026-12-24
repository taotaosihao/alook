"use client"

import { useId, useState, type SubmitEvent } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { PINNED_PAGE_LIMIT, PINNED_PAGE_TITLE_MAX, PINNED_PAGE_URL_MAX, type CommunityPinnedPage } from "@alook/shared"
import { PinOff } from "lucide-react"
import { toast } from "sonner"
import { MessageExternalLink } from "@/components/community/messages/markdown/message-external-link"
import { ArrowUpRight, Bookmark, File, Plus } from "@/components/icons/lucide"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { IconButton } from "@/components/ui/icon-button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { useConversationActivity } from "@/contexts/view-activity"
import { useCommunityMutationOrigin } from "@/hooks/community/community-origin"
import { useCommunityViewSource } from "@/hooks/community/use-community-view-source"
import type { ApiRequestOptions } from "@/lib/api/client"
import { workbenchPagePinsStorageKey } from "@/lib/community/account-local-storage"
import { isSafeExternalHttpUrl } from "@/lib/community/media/open-artifact-policy"
import { ApiError, isAbortError } from "@/lib/errors"
import { isAllowedExternalLinkUrl } from "@/lib/external-link"
import { useT } from "@/lib/i18n"
import { EmptyState } from "../empty-state"

const pinsPath = "/api/community/pinned-pages"
const control = "h-11 max-sm:after:inset-y-0 sm:h-9"

type PagePin = { title: string; url: string }
type PinFormError = { field?: "title" | "url"; message: string }

function normalizePagePinUrl(value: string): string | null {
  const href = value.trim()
  if (href.length > PINNED_PAGE_URL_MAX || !/^https:\/\/[^/?#\\\s]/i.test(href) || href.includes("\\")) return null
  if (!isAllowedExternalLinkUrl(href)) return null
  const url = isSafeExternalHttpUrl(href)
  return url && url.length <= PINNED_PAGE_URL_MAX ? url : null
}

/** Pins saved by earlier versions, which kept them in this browser only. */
function readBrowserPins(raw: string | null): PagePin[] {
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
    if (title && title.length <= PINNED_PAGE_TITLE_MAX && url) pins.set(url, { title, url })
  }
  return [...pins.values()]
}

type PinnedPagesFetch = <T>(path: string, options?: ApiRequestOptions) => Promise<T>

async function loadPinnedPages(request: PinnedPagesFetch, ownerUserId: string, signal: AbortSignal): Promise<CommunityPinnedPage[]> {
  const read = async () => (await request<{ pages: CommunityPinnedPage[] }>(pinsPath, { signal })).pages
  const pages = await read()
  const key = workbenchPagePinsStorageKey(ownerUserId)
  let raw: string | null = null
  try { raw = window.localStorage.getItem(key) } catch { return pages }
  if (raw === null) return pages

  const saved = new Set(pages.map((page) => page.url))
  const missing = readBrowserPins(raw).filter((pin) => !saved.has(pin.url))
  for (const pin of missing) {
    try {
      await request(pinsPath, { method: "POST", body: JSON.stringify(pin), signal })
    } catch (error) {
      if (isAbortError(error)) throw error
      if (error instanceof ApiError && error.status === 400) continue
      // Keep the browser copy; the next load tries again.
      return pages
    }
  }
  try {
    // Another tab running an earlier version may have added a pin meanwhile.
    if (window.localStorage.getItem(key) === raw) window.localStorage.removeItem(key)
  } catch { /* The import above is safe to repeat. */ }
  return missing.length ? read() : pages
}

function PagePins({ ownerUserId }: { ownerUserId: string }) {
  const t = useT()
  const formId = useId()
  const client = useQueryClient()
  const origin = useCommunityMutationOrigin()
  const view = useCommunityViewSource("workbench-pages")
  const active = useConversationActivity()
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState<ReadonlySet<string>>(() => new Set())
  const [formError, setFormError] = useState<PinFormError | null>(null)
  const canRequest = active && view.online
  const queryKey = ["pinned-pages", ownerUserId]
  const list = useQuery({
    queryKey,
    enabled: canRequest,
    retry: false,
    queryFn: ({ signal }) => loadPinnedPages(origin.fetch, ownerUserId, signal),
  })
  const pins = (list.data ?? []).filter((pin) => normalizePagePinUrl(pin.url) !== null)

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saving) return
    const data = new FormData(event.currentTarget)
    const title = String(data.get("title") ?? "").trim()
    if (!title || title.length > PINNED_PAGE_TITLE_MAX) {
      setFormError({ field: "title", message: t("pins.nameInvalid", { count: PINNED_PAGE_TITLE_MAX }) })
      return
    }
    const url = normalizePagePinUrl(String(data.get("url") ?? ""))
    if (!url) {
      setFormError({ field: "url", message: t("pins.linkInvalid") })
      return
    }
    const assert = view.tryCapture()
    if (!assert) return
    setSaving(true)
    setFormError(null)
    try {
      const { page } = await origin.fetch<{ page: CommunityPinnedPage }>(pinsPath, {
        method: "POST", body: JSON.stringify({ title, url }), signal: assert.signal, assertActive: assert,
      })
      assert()
      client.setQueryData<CommunityPinnedPage[]>(queryKey, (current = []) =>
        current.some((pin) => pin.id === page.id) ? current.map((pin) => pin.id === page.id ? page : pin) : [page, ...current])
      setOpen(false)
      void client.invalidateQueries({ queryKey })
    } catch (error) {
      if (isAbortError(error)) return
      setFormError({ message: error instanceof ApiError && error.status === 409
        ? t("pins.limit", { count: PINNED_PAGE_LIMIT }) : t("pins.saveError") })
    } finally {
      setSaving(false)
    }
  }

  const remove = async (pin: CommunityPinnedPage) => {
    setRemoving((current) => new Set(current).add(pin.id))
    try {
      await origin.fetch(`${pinsPath}/${encodeURIComponent(pin.id)}`, { method: "DELETE" })
      client.setQueryData<CommunityPinnedPage[]>(queryKey, (current) => current?.filter((page) => page.id !== pin.id))
    } catch (error) {
      if (!isAbortError(error) && !(error instanceof ApiError && error.status === 404)) toast.error(t("pins.removeError"))
    } finally {
      setRemoving((current) => { const next = new Set(current); next.delete(pin.id); return next })
      void client.invalidateQueries({ queryKey })
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Dialog open={open} onOpenChange={next => { if (saving) return; setFormError(null); setOpen(next) }}>
        <DialogTrigger render={<Button type="button" disabled={!canRequest} className={`${control} self-start px-4`} />}>
          <Plus aria-hidden="true" />
          {t("pins.add")}
        </DialogTrigger>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t("pins.add")}</DialogTitle>
            <DialogDescription>{t("pins.addDesc")}</DialogDescription>
          </DialogHeader>
          <form noValidate onSubmit={(event) => { void submit(event) }} className="flex min-w-0 flex-col gap-4">
            <Field>
              <FieldLabel htmlFor={`${formId}-title`}>{t("pins.name")}</FieldLabel>
              <Input id={`${formId}-title`} name="title" required maxLength={PINNED_PAGE_TITLE_MAX} autoComplete="off" disabled={saving}
                aria-invalid={formError?.field === "title" || undefined}
                aria-describedby={formError?.field === "title" ? `${formId}-error` : undefined}
                className="h-11 sm:h-9" />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${formId}-url`}>{t("pins.link")}</FieldLabel>
              <Input id={`${formId}-url`} name="url" type="url" required autoComplete="off" disabled={saving}
                placeholder="https://"
                aria-invalid={formError?.field === "url" || undefined}
                aria-describedby={formError?.field === "url" ? `${formId}-error` : undefined}
                className="h-11 sm:h-9" />
            </Field>
            {formError && <FieldError id={`${formId}-error`}>{formError.message}</FieldError>}
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" disabled={saving} className={control} />}>
                {t("pins.cancel")}
              </DialogClose>
              <Button type="submit" disabled={saving} className={control}>{t(saving ? "pins.saving" : "pins.add")}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {!view.online && !list.data ? <p className="text-sm text-muted-foreground">{t("pins.offline")}</p> : null}
      {list.isError ? (
        <div className="flex flex-wrap items-center gap-2">
          <FieldError>{t("pins.loadError")}</FieldError>
          <Button type="button" variant="outline" className={control} disabled={list.isFetching} onClick={() => { void list.refetch() }}>{t("pins.retry")}</Button>
        </div>
      ) : null}
      {canRequest && list.isPending ? (
        <div role="status" aria-label={t("pins.loading")} className="divide-y divide-border rounded-lg border border-border">
          {[0, 1].map((row) => <div key={row} className="flex h-14 items-center gap-2 px-4"><Skeleton className="size-4" /><Skeleton className="h-4 w-1/2" /></div>)}
        </div>
      ) : null}
      {list.data && pins.length === 0 ? (
        <div className="flex min-h-42">
          <EmptyState compact icon={Bookmark} label={t("pins.empty")} description={t("pins.emptyDesc")} />
        </div>
      ) : null}
      {pins.length > 0 ? (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {pins.map(pin => (
            <li key={pin.id} className="flex min-w-0 items-center gap-2 px-2 py-1">
              <MessageExternalLink href={pin.url} target="_blank" rel="noopener noreferrer" title={pin.url}
                className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 outline-none hover:bg-control-ghost-hover focus-visible:ring-2 focus-visible:ring-ring">
                <File className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{pin.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">{new URL(pin.url).host}</span>
                </span>
                <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </MessageExternalLink>
              <IconButton type="button" variant="ghost" size="icon-lg" tooltip={t("pins.remove")} aria-label={t("pins.removeAria", { title: pin.title })}
                className="size-11 text-muted-foreground max-sm:after:inset-y-0 sm:size-9"
                disabled={!canRequest || removing.has(pin.id)}
                onClick={() => { void remove(pin) }}>
                <PinOff aria-hidden="true" />
              </IconButton>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

export function WorkbenchPages({ ownerUserId }: { ownerUserId: string }) {
  return ownerUserId ? <PagePins key={ownerUserId} ownerUserId={ownerUserId} /> : null
}
