import { useId } from "react"
import { Button } from "@/components/ui/button"
import { usePhonePreview } from "@/hooks/community/use-phone-preview"
import { tid } from "@/lib/community/testids"
import { useT } from "@/lib/i18n"

export function MachinePhonePreview({ machineId, machineName, ownerUserId }: {
  machineId: string
  machineName: string
  ownerUserId: string
}) {
  const t = useT()
  const displayId = useId()
  const { preview, open, toggle, onFrameError } = usePhonePreview(machineId, ownerUserId)

  return (
    <div className="flex flex-col gap-2 border-t border-border pt-2">
      <div className="flex flex-wrap items-center gap-2">
        <p role="status" className="min-w-0 flex-1 text-xs text-muted-foreground">
          {preview.kind === "unavailable" && t("machines.screenUnavailable")}
          {preview.kind === "error" && t("machines.screenError")}
        </p>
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
              {t(preview.kind === "paused" ? "machines.screenPaused" : "machines.screenWaiting")}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
