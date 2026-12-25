"use client"

import { useAtom, useCreateAtom } from "@tanstack/react-store";
import { GoogleTagManager } from "@next/third-parties/google"
import { isMobile, isTauri } from "@alook/shared/mode"
import { usePathname } from "next/navigation"
import { useEffect, useRef } from "react"
import {
  ANALYTICS_CONSENT_CHANGE_EVENT,
  ANALYTICS_CONSENT_COOKIE,
  GOOGLE_ADS_SIGNUP_FRAME_ID,
  announceAnalyticsConsent,
  applyGoogleConsent,
  clearLandingAttribution,
  isPublicAnalyticsPath,
  persistAnalyticsConsent,
  publicAnalyticsReferrer,
  googleCommand,
  readAnalyticsConsent,
  startGoogleAds,
  type AnalyticsConsentDecision,
} from "@/lib/analytics-consent"
import { useAfterWindowLoad } from "@/hooks/use-after-window-load"
import { tid } from "@/lib/community/testids"

import { ANALYTICS_ORIGIN } from "@/lib/product-analytics-contract"

const GTM_ID = "GTM-56VHCCQZ"
const GA_DISABLE = "ga-disable-G-STBCL8F4ZY"

const reloadingDocuments = new WeakSet<object>()

export function reloadAnalyticsDocument() {
  if (reloadingDocuments.has(window)) return
  reloadingDocuments.add(window)
  window.location.reload()
}

export function useStoredAnalyticsConsent(syncGoogleConsent = false, pathname?: string | null) {
  const [ready, setReady] = useAtom(useCreateAtom(false))
  const [decision, setDecision] = useAtom(useCreateAtom<AnalyticsConsentDecision | null>(null))
  const [nativeMobile, setNativeMobile] = useAtom(useCreateAtom(false))
  const decisionRef = useRef<AnalyticsConsentDecision | null>(null)

  useEffect(() => {
    const native = isTauri()
    if (syncGoogleConsent && native) {
      Object.defineProperty(window, GA_DISABLE, {
        configurable: true,
        get: () => readAnalyticsConsent() !== "granted" || !isPublicAnalyticsPath(window.location.pathname),
      })
    }
    const refresh = (announce = false, initial = false) => {
      const next = readAnalyticsConsent()
      if (syncGoogleConsent && next === "denied") {
        clearLandingAttribution()
        document.getElementById("alook-product-events")?.remove()
        document.getElementById(GOOGLE_ADS_SIGNUP_FRAME_ID)?.remove()
      }
      const changed = next !== decisionRef.current
      if (syncGoogleConsent && (changed || initial)) {
        if (!native) {
          const decision = isPublicAnalyticsPath(window.location.pathname) ? next ?? "granted" : "denied"
          applyGoogleConsent(decision, "update", window.location.origin === ANALYTICS_ORIGIN ? decision : "denied")
        }
        else if (initial && next === "granted") applyGoogleConsent(next, "default")
      }
      if (syncGoogleConsent && !native && !initial && next === "denied"
        && decisionRef.current === "granted" && isPublicAnalyticsPath(window.location.pathname)) {
        reloadAnalyticsDocument()
      }
      decisionRef.current = next
      setDecision(next)
      if (syncGoogleConsent && announce && changed) announceAnalyticsConsent(next ?? "denied")
    }
    const onChange = (event: Event) => {
      if (!native) {
        refresh()
        return
      }
      const next = (event as CustomEvent<AnalyticsConsentDecision>).detail
      if (next !== "granted" && next !== "denied") return
      if (syncGoogleConsent) {
        applyGoogleConsent(next, decisionRef.current === null ? "default" : "update")
      }
      decisionRef.current = next
      setDecision(next)
    }
    const onCookieChange = (event: CookieChangeEvent) => {
      if ([...event.changed, ...event.deleted].some(cookie => cookie.name === ANALYTICS_CONSENT_COOKIE)) {
        refresh(true)
      }
    }
    const onResume = () => refresh(true)
    const onVisibility = () => {
      if (document.visibilityState === "visible") onResume()
    }
    window.addEventListener(ANALYTICS_CONSENT_CHANGE_EVENT, onChange)
    let cookieStore: CookieStore | undefined
    if (!native) {
      if (syncGoogleConsent) {
        try {
          cookieStore = window.cookieStore
          cookieStore?.addEventListener("change", onCookieChange)
        } catch {
          cookieStore = undefined
        }
      }
      window.addEventListener("focus", onResume)
      window.addEventListener("pageshow", onResume)
      document.addEventListener("visibilitychange", onVisibility)
    }
    refresh(!native, true)
    setNativeMobile(native && isMobile())
    setReady(true)
    return () => {
      window.removeEventListener(ANALYTICS_CONSENT_CHANGE_EVENT, onChange)
      cookieStore?.removeEventListener("change", onCookieChange)
      window.removeEventListener("focus", onResume)
      window.removeEventListener("pageshow", onResume)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [pathname, setDecision, setNativeMobile, setReady, syncGoogleConsent])

  return { ready, decision, nativeMobile }
}

export function AnalyticsConsent() {
  const pathname = usePathname()
  const { ready, decision, nativeMobile } = useStoredAnalyticsConsent(true, pathname)
  const afterWindowLoad = useAfterWindowLoad()
  const defaultStarted = useRef(false)

  useEffect(() => {
    if (!ready || !afterWindowLoad || nativeMobile || decision !== null || defaultStarted.current) return
    if (!pathname || !isPublicAnalyticsPath(pathname)) return
    defaultStarted.current = true
    void persistAnalyticsConsent("granted").then(() => announceAnalyticsConsent("granted")).catch(() => {})
  }, [afterWindowLoad, ready, nativeMobile, decision, pathname])

  const googleAllowed = ready && afterWindowLoad && !!pathname && isPublicAnalyticsPath(pathname) && (!isTauri() || decision === "granted")
  const allowed = googleAllowed && (isTauri() ? decision === "granted" : decision !== "denied")
  useEffect(() => {
    if (!isTauri() && allowed) startGoogleAds()
  }, [allowed, pathname])
  useEffect(() => {
    if (!isTauri() || decision !== "granted") return
    googleCommand("set", "page_referrer", publicAnalyticsReferrer(document.referrer, window.location.origin))
  }, [decision])

  return (
    <>
      {googleAllowed && (isTauri() || window.location.origin === ANALYTICS_ORIGIN) ? <GoogleTagManager gtmId={GTM_ID} /> : null}
      {allowed ? (
        <iframe
          key={pathname}
          title="Ahrefs analytics"
          data-testid={tid.ahrefsAnalyticsFrame}
          className="hidden"
          hidden aria-hidden="true"
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={`<title>Alook</title><script async src="https://analytics.ahrefs.com/analytics.js" data-key="Td2Wr/poHD0pDEV30W9xMw" data-page-location="${new URL(pathname!, window.location.origin).href.replace(/"/g, "%22")}"></script>`}
        />
      ) : null}
    </>
  )
}
