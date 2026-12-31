import "server-only";
import { randomUUID } from "node:crypto";
import { revalidatePath as nextRevalidatePath } from "next/cache";
import { after } from "next/server";
import { getSetting, setSetting } from "@/core/settings/store";

/**
 * The household pulse: two cheap indicators the kitchen screen and the phone
 * views check instead of re-rendering on a timer (Pavel 2026-12-22: the
 * kiosk kept the server awake and re-sent the whole page every 30 s, and
 * the sleep slideshow re-downloaded every photo).
 *
 * 1. `data`: changes whenever something on the hub may have changed: a token
 *    in core_settings (`kiosk.revision`) that every hub write replaces, plus
 *    the shopping revision (see app/kiosk/pulse-actions.ts).
 * 2. `build`: the deployed version (scripts/write-version.mjs), so a screen
 *    knows to load a new build.
 *
 * Reading them costs the device check and two one-row reads; no page render.
 */
const KEY = "kiosk.revision";

/** Pages whose data the kitchen screen or the phone hub shows. */
const HUB_PATHS = ["/kiosk", "/family", "/shopping", "/calendar", "/maintenance", "/trips"];

export function isHubPath(path: string): boolean {
  return HUB_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
}

export async function hubRevision(): Promise<string> {
  const v = await getSetting(KEY);
  return typeof v === "string" ? v : "0";
}

/** Something the hub shows changed: every screen re-renders on its next pulse. */
export async function markHubChanged(): Promise<void> {
  await setSetting(KEY, randomUUID());
}

export function buildVersion(): string {
  return process.env.HM_APP_VERSION ?? "dev";
}

let bumpQueued = false;
/** One bump per request, however many hub pages it revalidates. */
function queueBump() {
  if (bumpQueued) return;
  bumpQueued = true;
  const run = () => {
    bumpQueued = false;
    return markHubChanged().catch((err) => console.error(`[pulse] could not mark the hub changed: ${err instanceof Error ? err.message : err}`));
  };
  try {
    after(run);
  } catch {
    // Outside a request (tests, scripts): bump now.
    void run();
  }
}

/**
 * `revalidatePath` from next/cache that also moves the pulse when a hub page
 * is revalidated, so screens that did not make the change pick it up. Use
 * this one in server actions instead of importing next/cache directly.
 */
export function revalidatePath(path: string, type?: "layout" | "page"): void {
  nextRevalidatePath(path, type);
  if (isHubPath(path)) queueBump();
}
