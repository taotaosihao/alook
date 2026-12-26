"use client"

import { Component, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { useHasDocumentUpdate } from "@/hooks/use-auto-reload-blocker"
import { discoverDocumentUpdate, isChunkLoadError, reloadForLatestDocument } from "./business-schema-lifecycle"
import type { ViewRecovery } from "./view-recovery"
import { usePublicT as useT, type PublicMessageKey as MessageKey, type TranslatePublic as TranslateFn } from "@/lib/i18n/public"

const LABEL_KEYS = {
  "this view": "app.load.view",
  settings: "app.load.settings",
  "image preview": "app.load.imagePreview",
  "forwarded messages": "app.load.forwarded",
  "active sessions": "app.load.sessions",
  "the app": "app.load.app",
  "work thread": "app.load.workThread",
  Inbox: "app.load.inbox",
  emoji: "app.load.emoji",
  "code preview": "app.load.codePreview",
  "work turn": "app.load.workTurn",
  "trigger request": "app.load.trigger",
  attachment: "app.load.attachment",
  video: "app.load.video",
  memes: "app.load.memes",
} as const satisfies Record<string, MessageKey>
export type LazyLabel = keyof typeof LABEL_KEYS | (string & {})

function lazyLabelText(label: LazyLabel, t: TranslateFn): string {
  return Object.hasOwn(LABEL_KEYS, label) ? t(LABEL_KEYS[label as keyof typeof LABEL_KEYS]) : label
}

export type LoadControl = {
  active?: boolean
  inactive?: ReactNode
  scope?: string
  fallback?: ReactNode
  onFailure?: () => void
  dismiss?: () => void
  reload?: () => void
  onSlow?: () => void
  wrapReady?: (content: ReactNode) => ReactNode
  wrapStatus?: (status: ReactNode) => ReactNode
}

type FeedbackProps = {
  control: LoadControl
  phase: "failed" | "render"
  retry: () => void
  view?: typeof ViewRecovery
  compact?: boolean
  label?: LazyLabel
}

export function LazyFeedback({ control, phase, retry, view: Recovery, compact, label = "this view" }: FeedbackProps) {
  const t = useT()
  const { dismiss, wrapStatus } = control
  const hasDocumentUpdate = useHasDocumentUpdate()
  if (Recovery) return <Recovery compact={compact} chunk={phase === "failed"} retry={retry} />
  const updateAvailable = phase === "failed" && hasDocumentUpdate
  const message = phase === "render"
    ? t("app.load.contentError")
    : updateAvailable
      ? t("app.load.newVersionSentence")
      : t("app.load.error", { label: lazyLabelText(label, t) })
  const handleReload = () => {
    if (updateAvailable || !control.reload) void reloadForLatestDocument()
    else control.reload()
  }
  if (control.reload) {
    const entry = (
      <div role="alert" className="pointer-events-auto flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
        <p>{message}</p>
        <div className="flex flex-wrap justify-center gap-2">
          {!updateAvailable && <Button type="button" variant="outline" onClick={retry}>{t("app.tryAgain")}</Button>}
          <Button type="button" variant={updateAvailable ? "default" : "outline"} onClick={handleReload}>{t("app.reload")}</Button>
        </div>
      </div>
    )
    return wrapStatus ? wrapStatus(entry) : entry
  }
  const status = (
    <div className="pointer-events-auto flex flex-col items-center justify-center gap-2 p-3 text-center text-xs text-muted-foreground">
      <span role="alert" data-slot="community-chunk-load-error">{message}</span>
      <div className="flex flex-wrap justify-center gap-2">
        {updateAvailable
          ? <Button type="button" size="sm" onClick={handleReload}>{t("app.reload")}</Button>
          : <Button type="button" size="sm" variant="outline" onClick={retry}>{t("app.tryAgain")}</Button>}
        {dismiss && <Button type="button" size="sm" variant="ghost" onClick={dismiss}>{t("app.dismiss")}</Button>}
      </div>
    </div>
  )
  return wrapStatus ? wrapStatus(status) : status
}

type RenderBoundaryProps = { children: ReactNode; control: LoadControl; silent?: boolean; placeholder?: ReactNode }
type RenderBoundaryState = { failed: boolean; chunk: boolean; prevScope?: string; prevActive?: boolean }

export class LazyRenderBoundary extends Component<RenderBoundaryProps, RenderBoundaryState> {
  state: RenderBoundaryState = {
    failed: false,
    chunk: false,
    prevScope: this.props.control.scope,
    prevActive: this.props.control.active,
  }

  static getDerivedStateFromError(error: unknown): Partial<RenderBoundaryState> {
    return { failed: true, chunk: isChunkLoadError(error) }
  }

  static getDerivedStateFromProps(props: RenderBoundaryProps, state: RenderBoundaryState): Partial<RenderBoundaryState> | null {
    const scopeChanged = props.control.scope !== state.prevScope
    const reopened = props.control.active !== false && state.prevActive === false
    if (scopeChanged || reopened) {
      return { failed: false, chunk: false, prevScope: props.control.scope, prevActive: props.control.active }
    }
    if (props.control.active !== state.prevActive) {
      return { prevActive: props.control.active }
    }
    return null
  }

  override componentDidCatch(error: Error) {
    if (isChunkLoadError(error)) {
      void discoverDocumentUpdate({ reloadIfClean: true })
    }
  }

  render() {
    if (!this.state.failed) return this.props.children
    if (this.props.silent) return this.props.placeholder ?? null
    if (this.props.control.active === false) return null
    return (
      <LazyFeedback
        control={this.props.control}
        phase={this.state.chunk ? "failed" : "render"}
        retry={() => this.setState({ failed: false, chunk: false })}
      />
    )
  }
}
