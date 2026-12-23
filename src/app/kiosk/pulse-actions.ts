"use server";

import { after } from "next/server";
import { z } from "zod";
import { kioskAction } from "@/core/actions/kiosk-action";
import { buildVersion } from "@/core/kiosk/pulse";
import { syncGoogleCalendarsIfStale } from "@/modules/calendar/api";
import type { HubPulse } from "@/modules/family/ui/pulse";
import { currentPulseData } from "./pulse";


/** Calendars edited in Google itself are mirrored at most this often while a screen is checking in. */
const CALENDAR_MAX_AGE_MS = 10 * 60_000;

/**
 * The two cheap indicators (core/kiosk/pulse.ts): `data` moves when anything
 * the hub shows changed, `build` when a new deploy is live. No page render.
 * The kitchen screen and the phone hub re-render only when `data` moved.
 */
export const hubPulseAction = kioskAction("hub.view", z.object({}), async (): Promise<HubPulse> => {
  const data = await currentPulseData();
  // Keep the Google mirror reasonably fresh; a sync that finds changes moves `data` for the next check.
  const sync = () =>
    syncGoogleCalendarsIfStale(CALENDAR_MAX_AGE_MS).then(
      () => undefined,
      () => undefined,
    );
  try {
    after(sync);
  } catch {
    // Outside a request (tests): skip; the hourly cron keeps the mirror fresh.
  }
  return { data, build: buildVersion() };
});
