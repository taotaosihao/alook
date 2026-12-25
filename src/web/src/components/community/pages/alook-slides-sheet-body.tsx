"use client"

import { useDesktopPaneGuard, useDesktopPaneItem } from "@/contexts/community/desktop-pane-context"
import { useCallback, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { useAutoReloadBlocker } from "@/hooks/use-auto-reload-blocker"
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Code2Icon, ImagePlus, ListFilter, Pencil, Plus, Trash2, XIcon } from "@/components/icons/lucide"
import { ArtifactConflictBanner, ArtifactCornerActions, ArtifactErrorState, ArtifactWindowButtons, PageLoadingOverlay } from "@/components/community/pages/page-loading-overlay"
import { Button } from "@/components/ui/button"
import { IconButton } from "@/components/ui/icon-button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  countSlideClicks, defaultSlideFontForTheme, normalizeSlideHexColor, parseSlidesDeck, serializeSlidesDeck,
  SLIDE_ACCENT_SWATCHES, SLIDE_FONTS, SLIDE_LAYOUTS, SLIDE_THEMES, SLIDE_TONES,
  type SlideItem, type SlidesDeck, type SlideTheme,
} from "@alook/shared/slide-markdown"
import { SLIDE_BUILTIN_THEME_CSS, scopeSlideThemeCss } from "@alook/shared/slide-theme-css"
import { AlookDocConflictError, classifyPageViewerError, saveDocContent, uploadPageAsset, type AlookDocConflictSnapshot, type AlookDocPayload, type AlookPageOpenTarget } from "@/lib/community/media/open-artifact"
import { useAlookDocQuery } from "@/hooks/community/use-page-viewer-prefetch"
import { useSlideKeyboardNav } from "@/hooks/community/use-slides-stage"
import { tid } from "@/lib/community/testids"
import { cn } from "@/lib/utils"
import { SlideStage, SlideThumb } from "./alook-slides-stage"
import styles from "./alook-slides.module.css"
import { useT, type MessageKey } from "@/lib/i18n"

const THEME_META: Record<SlideTheme, { labelKey: MessageKey; bg: string; accent: string }> = {
  "alook-light": { labelKey: "chat.page.themeLight", bg: "#faf6ee", accent: "#3d67a8" },
  "alook-dark": { labelKey: "chat.page.themeDark", bg: "#0d0d0d", accent: "#5b7cff" },
  paper: { labelKey: "chat.page.themePaper", bg: "#faf6ee", accent: "#5e5446" },
  swiss: { labelKey: "chat.page.themeSwiss", bg: "#ffffff", accent: "#141414" },
  editorial: { labelKey: "chat.page.themeEditorial", bg: "#f7f2e7", accent: "#c84b31" },
  noir: { labelKey: "chat.page.themeNoir", bg: "#12141a", accent: "#9aa1b0" },
}

const CHOICE_LABEL_KEYS = {
  "layout:cover": "chat.page.layoutCover",
  "layout:default": "chat.page.layoutDefault",
  "layout:split": "chat.page.layoutSplit",
  "layout:two-col": "chat.page.layoutTwoCol",
  "layout:quote": "chat.page.layoutQuote",
  "font:serif": "chat.page.fontSerif",
  "font:sans": "chat.page.fontSans",
  "font:mono": "chat.page.fontMono",
  "tone:surface": "chat.page.toneSurface",
  "tone:tinted": "chat.page.toneTinted",
  "tone:inverted": "chat.page.toneInverted",
} as const satisfies Record<string, MessageKey>

export function AlookSlidesSheetSurface({
  openNonce: _openNonce, page, sourceMessageId, open, fullscreen, onToggleFullscreen, onClose, titleSlot, shareTrigger,
}: {
  openNonce: number; page: AlookPageOpenTarget | null; sourceMessageId?: string; open: boolean; fullscreen: boolean
  onToggleFullscreen: () => void; onClose: () => void
  titleSlot: (title: string, srOnly?: boolean) => React.ReactNode; shareTrigger: (pageId: string) => React.ReactNode
}) {
  const t = useT()
  const [savedDoc, setSavedDoc] = useState<AlookDocPayload | null>(null)
  const [editing, setEditing] = useState(false)
  const [draftMarkdown, setDraftMarkdown] = useState("")
  const [useCustomTheme, setUseCustomTheme] = useState(false)
  const [slideIdx, setSlideIdx] = useState(0)
  const [clickStep, setClickStep] = useState(0)
  const [showGrid, setShowGrid] = useState(false)
  const [showMd, setShowMd] = useState(false)
  const [saving, setSaving] = useState(false)
  const [uploadingImg, setUploadingImg] = useState(false)
  useAutoReloadBlocker(() => editing || saving || uploadingImg)
  const [conflict, setConflict] = useState<AlookDocConflictSnapshot | null>(null)
  const [customHex, setCustomHex] = useState("")
  const fileInputRef = useRef<HTMLInputElement>(null)

  const docQuery = useAlookDocQuery(page?.id ?? null, sourceMessageId, open)
  const doc = savedDoc ?? docQuery.data ?? null
  const activeMarkdown = editing ? draftMarkdown : (doc?.markdown ?? "")
  const deck = useMemo(() => parseSlidesDeck(activeMarkdown), [activeMarkdown])
  const safeIdx = Math.min(slideIdx, Math.max(0, deck.slides.length - 1))
  const currentSlide = deck.slides[safeIdx] ?? deck.slides[0]!
  const maxClicks = countSlideClicks(currentSlide)
  const activeThemeCss = editing ? (useCustomTheme ? (doc?.themeCss ?? null) : null) : (doc?.themeCss ?? null)
  const isDirty = editing && doc !== null && (draftMarkdown !== doc.markdown || useCustomTheme !== Boolean(doc.themeCss))
  useDesktopPaneGuard(isDirty, saving || uploadingImg)
  const embedded = Boolean(useDesktopPaneItem())
  const SideTag = embedded ? "div" : "aside"
  const displayTitle = doc?.title ?? page?.title ?? t("chat.common.slides")
  const assetBaseUrl = useMemo(() => {
    if (!page) return "/api/community/pages/none/assets"
    const base = `/api/community/pages/${encodeURIComponent(page.id)}/assets`
    const srcId = sourceMessageId?.trim()
    return srcId ? `${base}?sourceMessageId=${encodeURIComponent(srcId)}` : base
  }, [page, sourceMessageId])

  const commitDeck = useCallback((fn: (prev: SlidesDeck) => SlidesDeck) => setDraftMarkdown(serializeSlidesDeck(fn(deck))), [deck])
  const updateCurrentSlide = useCallback((patch: Partial<SlideItem>) => {
    commitDeck((prev) => ({ ...prev, slides: prev.slides.map((s, i) => (i === safeIdx ? { ...s, ...patch } : s)) }))
  }, [commitDeck, safeIdx])

  const goNext = useCallback(() => {
    if (!editing && clickStep < maxClicks) { setClickStep((c) => c + 1); return }
    if (safeIdx < deck.slides.length - 1) { setSlideIdx(safeIdx + 1); setClickStep(0) }
  }, [clickStep, deck.slides.length, editing, maxClicks, safeIdx])

  const goPrev = useCallback(() => {
    if (!editing && clickStep > 0) { setClickStep((c) => c - 1); return }
    if (safeIdx > 0) { setSlideIdx(safeIdx - 1); setClickStep(editing ? 0 : countSlideClicks(deck.slides[safeIdx - 1]!)) }
  }, [clickStep, deck.slides, editing, safeIdx])

  const toggleGrid = useCallback(() => setShowGrid((v) => !v), [])
  const closeGrid = useCallback(() => setShowGrid(false), [])
  useSlideKeyboardNav({ enabled: open, showGrid, onNext: goNext, onPrev: goPrev, onToggleGrid: toggleGrid, onCloseGrid: closeGrid })

  const handleEnterEdit = useCallback(() => {
    if (!doc?.canEdit) return
    setDraftMarkdown(doc.markdown); setUseCustomTheme(Boolean(doc.themeCss)); setConflict(null); setShowGrid(false); setEditing(true)
  }, [doc])

  const performSave = useCallback(async (overrideEtag?: string) => {
    if (!doc || !page || saving) return
    setSaving(true); setConflict(null)
    try {
      const updated = await saveDocContent(page.id, {
        markdown: draftMarkdown,
        ...(Boolean(doc.themeCss) && !useCustomTheme ? { themeCss: null } : {}),
        ifMatch: overrideEtag ?? doc.etag,
        sourceMessageId,
      })
      setSavedDoc(updated); setDraftMarkdown(updated.markdown); setUseCustomTheme(Boolean(updated.themeCss)); setEditing(false)
      toast.success(t("chat.page.slidesSaved"))
    } catch (error) {
      if (error instanceof AlookDocConflictError) { setConflict(error.current ?? null); toast.error(t("chat.page.slidesConflict")) }
      else toast.error(error instanceof Error ? error.message : t("chat.page.slidesSaveFailed"))
    } finally { setSaving(false) }
  }, [doc, draftMarkdown, page, saving, sourceMessageId, useCustomTheme, t])

  const handleImageUpload = useCallback(async (file: File) => {
    if (!page || uploadingImg) return
    setUploadingImg(true)
    try {
      const res = await uploadPageAsset(page.id, file, { sourceMessageId })
      const alt = file.name.replace(/\.[^.]+$/, "").replace(/[\[\]\r\n]+/g, " ").trim().slice(0, 60) || t("chat.page.slideImage")
      updateCurrentSlide({ body: `${currentSlide.body.trim()}\n\n![${alt}](${res.path})`.trim() })
      toast.success(t("chat.page.imageAdded"))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("chat.page.imageFailed"))
    } finally { setUploadingImg(false) }
  }, [currentSlide.body, page, sourceMessageId, updateCurrentSlide, uploadingImg, t])

  const handleAddSlide = () => {
    commitDeck((p) => { const n = [...p.slides]; n.splice(safeIdx + 1, 0, { layout: "default", tone: "surface", clicks: false, body: t("chat.page.newSlide") }); return { ...p, slides: n } })
    setSlideIdx(safeIdx + 1)
  }
  const handleMoveSlide = (dir: -1 | 1) => {
    const target = safeIdx + dir
    if (target < 0 || target >= deck.slides.length) return
    commitDeck((p) => { const n = [...p.slides]; const [m] = n.splice(safeIdx, 1); n.splice(target, 0, m!); return { ...p, slides: n } })
    setSlideIdx(target)
  }
  const handleDeleteSlide = () => {
    if (deck.slides.length <= 1) return
    commitDeck((p) => ({ ...p, slides: p.slides.filter((_, i) => i !== safeIdx) }))
    setSlideIdx(Math.max(0, safeIdx - 1))
  }

  const showHeader = Boolean(doc?.canEdit)
  const errorInfo = docQuery.isError && !doc ? classifyPageViewerError(docQuery.error) : null
  const counterLabel = `${String(safeIdx + 1).padStart(2, "0")} / ${String(deck.slides.length).padStart(2, "0")}`
  const scopeId = `slides-${(page?.id ?? "none").replace(/[^A-Za-z0-9_-]/g, "")}`
  const scopedThemeCss = useMemo(
    () => (activeThemeCss ? scopeSlideThemeCss(activeThemeCss, `[data-slide-scope="${scopeId}"]`, assetBaseUrl) : ""),
    [activeThemeCss, assetBaseUrl, scopeId],
  )

  return (
    <div className={`${styles.shell} alook-slide-stage`} data-slide-scope={scopeId} data-theme={activeThemeCss ? "custom" : deck.theme} data-font={deck.font} style={!activeThemeCss && deck.accent ? ({ "--slide-accent": deck.accent } as React.CSSProperties) : undefined}>
      <style>{SLIDE_BUILTIN_THEME_CSS}</style>
      {scopedThemeCss && <style data-slides-custom-theme="true">{scopedThemeCss}</style>}
      {showHeader ? (
        <header data-testid={tid.slidesHeader} className={styles.floatingHeader}>
          <div className={`${styles.floatingTitle} flex min-w-0 items-baseline gap-2.5`}>
            {titleSlot(displayTitle, false)}
            <span data-testid={tid.slidesCounter} className="hidden shrink-0 font-mono text-xs tabular-nums opacity-70 sm:inline">{counterLabel}</span>
            {editing && <span className={cn("size-1.5 shrink-0 rounded-full", isDirty ? "bg-warning" : "bg-primary")} aria-hidden="true" />}
          </div>

          <div className="flex shrink-0 items-center gap-0.5 rounded-full border border-border bg-card px-1.5 py-1 text-foreground shadow-sm">
            <Button type="button" variant={showGrid ? "secondary" : "ghost"} size="sm" data-testid={tid.slidesGridTrigger} onClick={() => setShowGrid((v) => !v)} className="hidden h-8 px-2 text-xs font-medium sm:inline-flex">{t("chat.page.grid")}</Button>
            <Button type="button" variant={showMd ? "secondary" : "ghost"} size="sm" data-testid={tid.slidesMdTrigger} onClick={() => setShowMd((v) => !v)} className="h-8 gap-1 px-2 text-xs font-medium">
              <Code2Icon className="size-3.5" aria-hidden="true" /><span className="hidden sm:inline">MD</span>
            </Button>

            {editing && (
              <>
                <Popover>
                  <PopoverTrigger render={<Button type="button" variant="ghost" size="sm" data-testid={tid.slidesLayoutTrigger} className="h-8 gap-1 px-2 text-xs font-medium" />}>
                    <ListFilter className="size-3.5" aria-hidden="true" /><span className="hidden sm:inline">{t("chat.page.layout")}</span>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-56 p-3">
                    <p className="mb-2 text-xs font-medium text-foreground">{t("chat.page.slideLayout")}</p>
                    <div className="grid grid-cols-2 gap-1.5">
                      {SLIDE_LAYOUTS.map((l) => <Button key={l} type="button" size="sm" variant={currentSlide.layout === l ? "default" : "outline"} onClick={() => updateCurrentSlide({ layout: l })} className="h-8 text-xs capitalize">{t(CHOICE_LABEL_KEYS[`layout:${l}`])}</Button>)}
                    </div>
                    <label className="mt-3 flex items-center justify-between gap-2 text-xs text-foreground">
                      <span>{t("chat.page.steps")}</span>
                      <input type="checkbox" checked={currentSlide.clicks} onChange={(e) => updateCurrentSlide({ clicks: e.target.checked })} />
                    </label>
                  </PopoverContent>
                </Popover>

                <Popover>
                  <PopoverTrigger render={<IconButton type="button" variant="ghost" size="icon-sm" data-testid={tid.slidesImageTrigger} tooltip={t("chat.page.addImage")} className="size-8" />}>
                    <ImagePlus className="size-4" aria-hidden="true" />
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-60 p-3">
                    <p className="mb-2 text-xs font-medium text-foreground">{t("chat.page.slideImage")}</p>
                    <input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleImageUpload(f); e.target.value = "" }} />
                    <Button type="button" size="sm" variant="secondary" disabled={uploadingImg} onClick={() => fileInputRef.current?.click()} className="w-full text-xs">{uploadingImg ? t("chat.page.uploading") : t("chat.page.uploadImage")}</Button>
                    <p className="mt-2 text-xs text-muted-foreground">{t("chat.page.dropSlide")}</p>
                  </PopoverContent>
                </Popover>
              </>
            )}

            <Popover>
              <PopoverTrigger render={<button type="button" aria-label={t("chat.page.styleAria")} data-testid={tid.slidesStyleTrigger} onClick={() => { if (!editing && doc?.canEdit) handleEnterEdit() }} className="inline-flex size-8 items-center justify-center rounded-full outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1" />}>
                <span className="size-4 rounded-full border border-border" style={{ background: currentSlide.accent ?? deck.accent ?? "#3D67A8" }} />
              </PopoverTrigger>
              <PopoverContent align="end" className="w-64 p-3">
                <div className="flex flex-col gap-3">
                  <div>
                    <p className="mb-1.5 text-xs font-medium text-foreground">{t("chat.page.deckTheme")}</p>
                    {doc?.themeCss && (
                      <Button type="button" size="sm" variant={activeThemeCss ? "default" : "outline"} aria-pressed={Boolean(activeThemeCss)} onClick={() => setUseCustomTheme(true)} className="mb-1.5 h-7 w-full justify-between px-2.5 text-xs">
                        <span>{t("chat.page.custom")}</span>
                        <span className={cn("font-mono text-xs", activeThemeCss ? "opacity-80" : "text-muted-foreground")}>theme.css</span>
                      </Button>
                    )}
                    <div className="grid grid-cols-2 gap-1.5">
                      {SLIDE_THEMES.map((theme) => {
                        const selected = !activeThemeCss && deck.theme === theme
                        const meta = THEME_META[theme]
                        return (
                          <Button key={theme} type="button" size="sm" variant={selected ? "default" : "outline"} aria-pressed={selected} onClick={() => { setUseCustomTheme(false); commitDeck((p) => ({ ...p, theme, font: p.font === defaultSlideFontForTheme(p.theme) ? defaultSlideFontForTheme(theme) : p.font })) }} className="h-7 justify-start gap-1.5 px-2 text-xs">
                            <span aria-hidden="true" className="size-3 shrink-0 rounded-full border border-border/70" style={{ background: `linear-gradient(135deg, ${meta.bg} 55%, ${meta.accent} 55%)` }} />
                            <span className="truncate">{t(meta.labelKey)}</span>
                          </Button>
                        )
                      })}
                    </div>
                  </div>
                  <div>
                    <p className="mb-1.5 text-xs font-medium text-foreground">{t("chat.page.font")}</p>
                    <div className="grid grid-cols-3 gap-1.5">
                      {SLIDE_FONTS.map((f) => <Button key={f} type="button" size="sm" variant={deck.font === f ? "default" : "outline"} onClick={() => commitDeck((p) => ({ ...p, font: f }))} className="h-7 text-xs capitalize">{t(CHOICE_LABEL_KEYS[`font:${f}`])}</Button>)}
                    </div>
                  </div>
                  <div>
                    <p className="mb-1.5 text-xs font-medium text-foreground">{t("chat.page.accent")}</p>
                    <div className="flex items-center gap-1.5">
                      {SLIDE_ACCENT_SWATCHES.map((hex) => <button key={hex} type="button" aria-label={t("chat.page.accentHex", { hex })} onClick={() => commitDeck((p) => ({ ...p, accent: hex }))} className={cn("size-6 rounded-full border outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1", deck.accent?.toLowerCase() === hex.toLowerCase() ? "ring-2 ring-ring" : "border-border")} style={{ background: hex }} />)}
                    </div>
                    <div className="mt-2 flex gap-1.5">
                      <input type="text" value={customHex} onChange={(e) => setCustomHex(e.target.value)} placeholder="#3D67A8" aria-label={t("chat.page.accentCustom")} className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 font-mono text-xs" />
                      <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => { const valid = normalizeSlideHexColor(customHex); if (valid) updateCurrentSlide({ accent: valid }) }}>{t("chat.page.slide")}</Button>
                    </div>
                  </div>
                  <div>
                    <p className="mb-1.5 text-xs font-medium text-foreground">{t("chat.page.slideTone")}</p>
                    <div className="grid grid-cols-3 gap-1.5">
                      {SLIDE_TONES.map((tone) => <Button key={tone} type="button" size="sm" variant={currentSlide.tone === tone ? "default" : "outline"} onClick={() => updateCurrentSlide({ tone })} className="h-7 text-xs capitalize">{t(CHOICE_LABEL_KEYS[`tone:${tone}`])}</Button>)}
                    </div>
                  </div>
                </div>
              </PopoverContent>
            </Popover>

            {!editing ? (
              <>
                <Button type="button" variant="ghost" size="sm" data-testid={tid.slidesEditButton} onClick={handleEnterEdit} className="h-8 gap-1 px-2 text-xs font-medium">
                  <Pencil className="size-3.5" aria-hidden="true" /><span>{t("chat.common.edit")}</span>
                </Button>
                {page && doc?.canManageShare && shareTrigger(page.id)}
              </>
            ) : (
              <>
                <Button type="button" variant="ghost" size="sm" disabled={saving} data-testid={tid.slidesCancelButton} onClick={() => { setEditing(false); setConflict(null) }} className="h-8 px-2 text-xs font-medium">{t("todos.cancel")}</Button>
                <Button type="button" variant="default" size="sm" disabled={saving || !isDirty} data-testid={tid.slidesSaveButton} onClick={() => { void performSave() }} className="h-8 px-2.5 text-xs font-medium">{saving ? t("todos.saving") : t("chat.common.save")}</Button>
              </>
            )}

            <ArtifactWindowButtons fullscreen={fullscreen} onToggleFullscreen={onToggleFullscreen} onClose={onClose} closeTooltip={t("chat.page.closeSlides")} compactClose />
          </div>
        </header>
      ) : (
        <>
          <div className="sr-only">{titleSlot(displayTitle, true)}</div>
          <ArtifactCornerActions fullscreen={fullscreen} onToggleFullscreen={onToggleFullscreen} onClose={onClose} closeTooltip={t("chat.page.closeSlides")} />
        </>
      )}

      {conflict && editing && (
        <ArtifactConflictBanner
          message={t("chat.page.slidesChanged")}
          saving={saving}
          onReload={() => {
            if (!doc) return
            setSavedDoc({ ...doc, title: conflict.title, markdown: conflict.markdown, themeCss: conflict.themeCss, etag: conflict.etag, updatedAt: conflict.updatedAt })
            setDraftMarkdown(conflict.markdown); setUseCustomTheme(Boolean(conflict.themeCss)); setConflict(null)
          }}
          onOverwrite={() => { void performSave(conflict.etag) }}
        />
      )}

      {docQuery.isPending && !doc && <PageLoadingOverlay compact label={t("chat.page.openingSlides")} testId={tid.openArtifactStatus} />}
      {errorInfo && <ArtifactErrorState error={errorInfo} onRetry={() => { void docQuery.refetch() }} onClose={onClose} />}

      {doc && (
        <div className={styles.workspace}>
          {editing && !showGrid && (
            <SideTag className={`${styles.filmstrip} text-foreground`} aria-label={t("chat.page.slidesList")}>
              <div className="flex items-center justify-between border-b border-border px-2.5 py-2">
                <span className="text-xs font-medium text-muted-foreground">{t("chat.common.slides")}</span>
                <div className="flex items-center gap-0.5">
                  <IconButton type="button" variant="ghost" size="icon-sm" tooltip={t("chat.page.moveUp")} disabled={safeIdx === 0} onClick={() => handleMoveSlide(-1)} className="size-6"><ArrowUp className="size-3" /></IconButton>
                  <IconButton type="button" variant="ghost" size="icon-sm" tooltip={t("chat.page.moveDown")} disabled={safeIdx >= deck.slides.length - 1} onClick={() => handleMoveSlide(1)} className="size-6"><ArrowDown className="size-3" /></IconButton>
                  <IconButton type="button" variant="ghost" size="icon-sm" tooltip={t("chat.page.addSlide")} onClick={handleAddSlide} className="size-6"><Plus className="size-3" /></IconButton>
                  <IconButton type="button" variant="ghost" size="icon-sm" tooltip={t("chat.page.deleteSlide")} disabled={deck.slides.length <= 1} onClick={handleDeleteSlide} className="size-6"><Trash2 className="size-3" /></IconButton>
                </div>
              </div>
              <ScrollArea className="min-h-0 flex-1">
                <div className="flex flex-col gap-2 p-2">
                  {deck.slides.map((s, idx) => (
                    <button key={idx} type="button" onClick={() => { setSlideIdx(idx); setClickStep(0) }} className={cn("flex flex-col items-start gap-1 rounded-lg p-1 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring", idx === safeIdx ? "bg-accent ring-1 ring-primary" : "hover:bg-accent/50")}>
                      <SlideThumb slide={s} deckAccent={deck.accent} assetBaseUrl={assetBaseUrl} width={118} />
                      <span className="px-1 font-mono text-xs text-muted-foreground">{String(idx + 1).padStart(2, "0")}</span>
                    </button>
                  ))}
                </div>
              </ScrollArea>
            </SideTag>
          )}

          <div className={styles.stageArea}>
            {showGrid ? (
              <ScrollArea className="h-full w-full">
                <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3">
                  {deck.slides.map((s, idx) => (
                    <button key={idx} type="button" onClick={() => { setSlideIdx(idx); setClickStep(0); setShowGrid(false) }} className={cn("flex flex-col items-center gap-2 rounded-xl border border-border bg-card p-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring", idx === safeIdx ? "ring-2 ring-primary" : "hover:bg-accent/40")}>
                      <SlideThumb slide={s} deckAccent={deck.accent} assetBaseUrl={assetBaseUrl} width={220} />
                      <span className="font-mono text-xs text-muted-foreground">{t("chat.page.slide")}{" "}{idx + 1}</span>
                    </button>
                  ))}
                </div>
              </ScrollArea>
            ) : (
              <SlideStage slide={currentSlide} deckAccent={deck.accent} assetBaseUrl={assetBaseUrl} clickStep={clickStep} editable={editing} onChangeSlide={updateCurrentSlide} onDropImage={(file) => { void handleImageUpload(file) }} />
            )}

            {!showGrid && (
              <nav className={`${styles.navPill} text-foreground`} aria-label={t("chat.page.slideNav")}>
                <IconButton type="button" variant="ghost" size="icon-sm" data-testid={tid.slidesPrev} tooltip={t("chat.page.prevSlide")} disabled={safeIdx === 0 && clickStep === 0} onClick={goPrev} className="size-7 shrink-0 rounded-full"><ChevronLeft className="size-4" /></IconButton>
                <div className="hidden min-w-0 items-center gap-1.5 overflow-hidden px-1.5 py-1.5 sm:flex">
                  {deck.slides.map((_, idx) => <button key={idx} type="button" aria-label={t("chat.page.slideNumber", { number: idx + 1 })} data-active={idx === safeIdx ? "true" : "false"} onClick={() => { setSlideIdx(idx); setClickStep(0) }} className={styles.dotBtn} />)}
                </div>
                <span className={cn("shrink-0 whitespace-nowrap px-1 font-mono text-xs tabular-nums text-muted-foreground", showHeader && "sm:hidden")}>{counterLabel}</span>
                <IconButton type="button" variant="ghost" size="icon-sm" data-testid={tid.slidesNext} tooltip={t("chat.page.nextSlide")} disabled={safeIdx === deck.slides.length - 1 && (editing || clickStep >= maxClicks)} onClick={goNext} className="size-7 shrink-0 rounded-full"><ChevronRight className="size-4" /></IconButton>
              </nav>
            )}
          </div>

          {showMd && (
            <SideTag className="flex w-72 shrink-0 flex-col border-l border-border bg-card sm:w-80">
              <div className="flex items-center justify-between border-b border-border px-3 py-2">
                <span className="font-mono text-xs font-medium text-foreground">slides.md</span>
                <IconButton type="button" variant="ghost" size="icon-sm" tooltip={t("chat.page.closeMarkdown")} onClick={() => setShowMd(false)} className="size-6"><XIcon className="size-3.5" /></IconButton>
              </div>
              <textarea value={activeMarkdown} readOnly={!editing} onChange={(e) => { if (editing) setDraftMarkdown(e.target.value) }} aria-label={t("chat.page.slidesSource")} className="min-h-0 flex-1 resize-none bg-transparent p-3 font-mono text-xs leading-relaxed text-foreground outline-none" />
            </SideTag>
          )}
        </div>
      )}
    </div>
  )
}
