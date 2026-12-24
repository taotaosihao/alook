"use client";

import dynamic from "next/dynamic";

const MockNetworkPill = dynamic(() => import("./mock-network-pill").then(module => module.MockNetworkPill));

export function MockNetworkBanner() {
  const enabled =
    process.env.NODE_ENV === "development" &&
    process.env.NEXT_PUBLIC_MOCK_NETWORK === "true";
  return enabled ? <MockNetworkPill /> : null;
}
