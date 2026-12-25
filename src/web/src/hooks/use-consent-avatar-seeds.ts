"use client"

import { useEffect, useState } from "react"

/** Fixed seeds for the server render, then random ones once mounted. */
export function useConsentAvatarSeeds() {
  const [seeds, setSeeds] = useState(["analytics-consent-lantern", "analytics-consent-pocket", "analytics-consent-orbit"])
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- random seeds must not differ from the server render
    setSeeds(Array.from({ length: 3 }, (_, index) => (
      globalThis.crypto?.randomUUID?.() ?? `analytics-consent-${Date.now()}-${index}`
    )))
  }, [])
  return seeds
}
