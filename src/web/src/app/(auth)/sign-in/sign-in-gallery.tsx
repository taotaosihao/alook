"use client"

import { Button } from "@/components/ui/button"
import { LandingShellMotion } from "@/components/home/landing-shell-motion"
import type { LandingScene } from "@/components/home/landing-shell-motion-timeline"
import galleryStyles from "@/components/home/landing-shell-motion.module.css"
import { useSignInGallery } from "@/hooks/use-sign-in-gallery"
import { usePublicT as useT, type PublicMessageKey as MessageKey } from "@/lib/i18n/public"

const galleryScenes: readonly { scene: LandingScene; labelKey: MessageKey; descriptionKey: MessageKey }[] = [
  {
    scene: "server",
    labelKey: "app.auth.gallery.server",
    descriptionKey: "app.auth.gallery.serverDesc",
  },
  {
    scene: "spaces",
    labelKey: "app.auth.gallery.spaces",
    descriptionKey: "app.auth.gallery.spacesDesc",
  },
  {
    scene: "machine",
    labelKey: "app.auth.gallery.machine",
    descriptionKey: "app.auth.gallery.machineDesc",
  },
  {
    scene: "provider",
    labelKey: "app.auth.gallery.provider",
    descriptionKey: "app.auth.gallery.providerDesc",
  },
]

export function SignInProductGallery() {
  const t = useT()
  const { active, setActive } = useSignInGallery(galleryScenes)
  const activeScene = galleryScenes[active]

  return (
    <div className={`${galleryStyles.galleryContainer} flex h-full min-h-0 flex-col items-center justify-center p-4 lg:p-8`}>
      <div
        className={`${galleryStyles.galleryFrame} w-full bg-background ring-1 ring-border/60 shadow-lg`}
        role="img"
        aria-label={t(activeScene.labelKey)}
      >
        <LandingShellMotion
          key={activeScene.scene}
          scene={activeScene.scene}
        />
      </div>
      <div className={`${galleryStyles.galleryFooter} mt-4`}>
        <div aria-live="polite">
          <p className="font-mono text-xs font-medium uppercase tracking-widest text-muted-foreground">
            {String(active + 1).padStart(2, "0")} / {String(galleryScenes.length).padStart(2, "0")}
          </p>
          <p className="mt-1 text-sm font-medium text-foreground">
            {t(activeScene.labelKey)}
          </p>
          <p className="mt-0.5 max-w-lg text-xs leading-relaxed text-muted-foreground">
            {t(activeScene.descriptionKey)}
          </p>
        </div>
        <div className={galleryStyles.gallerySwitcher} aria-label={t("app.auth.gallery.aria")}>
          {galleryScenes.map((item, i) => (
            <Button variant="ghost" size="icon"
              key={item.scene}
              onClick={() => setActive(i)}
              className="grid size-8 place-items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={t("app.auth.gallery.show", { name: t(item.labelKey) })}
              aria-pressed={i === active}
            >
              <span
                className="h-1.5 rounded-full transition duration-300"
                style={{
                  width: i === active ? 16 : 6,
                  backgroundColor: i === active
                    ? "var(--foreground)"
                    : "var(--muted-foreground)",
                  opacity: i === active ? 1 : 0.3,
                }}
              />
            </Button>
          ))}
        </div>
      </div>
    </div>
  )
}
