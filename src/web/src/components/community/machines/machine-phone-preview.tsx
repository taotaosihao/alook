import { useId } from "react"
import { Button } from "@/components/ui/button"
import { usePhonePreview } from "@/hooks/community/use-phone-preview"
import { tid } from "@/lib/community/testids"
import { useT } from "@/lib/i18n"

const NOTICES = {
  manual: "machines.screenNoticeManual",
  moving: "machines.screenNoticeMoving",
  owner_required: "machines.screenNoticeOwner",
  idle: "machines.screenNoticeIdle",
  starting: "machines.screenNoticeStarting",
  locked: "machines.screenNoticeLocked",
  lost: "machines.screenNoticeLost",
  waiting: "machines.screenWaiting",
} as const

const STATES = {
  running: "machines.screenStepRunning",
  asking: "machines.screenStepAsking",
  failed: "machines.screenStepFailed",
} as const

export function MachinePhonePreview({ machineId, machineName, ownerUserId }: {
  machineId: string
  machineName: string
  ownerUserId: string
}) {
  const t = useT()
  const displayId = useId()
  const { preview, open, steps, handoff, handing, hand, toggle, onFrameError } = usePhonePreview(machineId, ownerUserId)

  return (
    <div className="flex flex-col gap-2 border-t border-border pt-2">
      <div className="flex flex-wrap items-center gap-2">
        <p role="status" className="min-w-0 flex-1 text-xs text-muted-foreground">
          {preview.kind === "unavailable" && t("machines.screenUnavailable")}
          {preview.kind === "error" && t("machines.screenError")}
          {handing === "locked" && t("machines.screenNoticeLocked")}
          {handing === "failed" && t("machines.screenHandoffFailed")}
        </p>
        {handoff && (
          <Button
            type="button"
            variant={handoff === "takeover" ? "default" : "secondary"}
            size="sm"
            className="h-11 shrink-0 sm:h-8"
            disabled={handing === "sending"}
            data-testid={tid.machinePhoneHandoff(machineId)}
            onClick={() => { void hand(handoff) }}
          >
            {t(handoff === "takeover" ? "machines.screenTakeOver" : "machines.screenGiveBack")}
          </Button>
        )}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="h-11 shrink-0 sm:h-8"
          aria-expanded={open}
          aria-controls={open ? displayId : undefined}
          data-testid={tid.machinePhonePreviewToggle(machineId)}
          onClick={toggle}
        >
          {t(open ? "machines.screenHide" : "machines.screenShow")}
        </Button>
      </div>
      {open && (
        <div id={displayId} data-testid={tid.machinePhonePreviewDisplay(machineId)} className="relative grid h-80 max-h-[50dvh] place-items-center overflow-hidden rounded-lg border border-border bg-muted">
          {preview.kind === "frame" ? (
            <img className="absolute inset-0 size-full object-contain" src={`data:image/jpeg;base64,${preview.jpeg}`} alt={t("machines.screenAlt", { name: machineName })} onError={onFrameError} />
          ) : (
            <p role="status" className="px-4 text-center text-sm text-muted-foreground">
              {t(preview.kind === "paused" ? "machines.screenPaused" : preview.kind === "notice" ? NOTICES[preview.notice] : "machines.screenWaiting")}
            </p>
          )}
        </div>
      )}
      {open && steps.length > 0 && (
        <ol aria-label={t("machines.screenSteps")} className="flex flex-col gap-1 text-xs text-muted-foreground">
          {steps.map(({ text, state }, index) => (
            // eslint-disable-next-line react/no-array-index-key -- steps are plain lines without an identity
            <li key={index} className={state === "running" || state === "asking" ? "text-foreground" : undefined}>
              {state === "done" ? text : t(STATES[state], { step: text })}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
