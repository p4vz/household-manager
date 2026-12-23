"use client";

import { useRouter } from "next/navigation";
import { CURRENT_VERSION } from "@/components/pwa/app-version";
import type { HubPulse } from "./pulse";
import { useHubPulse } from "./use-hub-pulse";

/**
 * Keeps a phone page in step with the kitchen screen and other phones: it
 * checks the two hub indicators (pulse.ts) while on screen, and as soon as
 * the app comes back to the foreground, and re-renders only when the data
 * moved. A new build is left to the app's own update banner.
 */
export function LiveRefresh({ pulse, pulseData }: { pulse: (input: Record<string, never>) => Promise<HubPulse>; pulseData: string }) {
  const router = useRouter();
  useHubPulse(pulse, pulseData, CURRENT_VERSION, { onChange: () => router.refresh() });
  return null;
}
