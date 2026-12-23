/**
 * When the kitchen screen and the phone hub check in, and what they do with
 * the answer. Pure, so it is unit tested; the timers live in use-hub-pulse.ts.
 *
 * A check-in reads two indicators (core/kiosk/pulse.ts): `data` and `build`.
 * The page re-renders only when `data` moved (or after MAX_STALE_MS, for
 * things nobody marks: the clock moving past the chore rollover, the
 * weather). Between check-ins nothing reaches the server, so it can sleep.
 *
 * - In use (touched in the last ACTIVE_WINDOW_MS): every ACTIVE_PULSE_MS.
 * - Left alone: every IDLE_PULSE_MS. The first touch after that checks at once,
 *   so someone walking up sees changes made elsewhere within a second or two.
 */
export const ACTIVE_PULSE_MS = 15_000;
export const ACTIVE_WINDOW_MS = 2 * 60_000;
export const IDLE_PULSE_MS = 15 * 60_000;
export const MAX_STALE_MS = 60 * 60_000;

export type HubPulse = { data: string; build: string };

export function isActive(now: number, lastTouchAt: number): boolean {
  return now - lastTouchAt < ACTIVE_WINDOW_MS;
}

/** How long until the next check-in. */
export function pulseDelay(now: number, lastTouchAt: number): number {
  return isActive(now, lastTouchAt) ? ACTIVE_PULSE_MS : IDLE_PULSE_MS;
}

/**
 * What a check-in answer means. `lastData` is what the page on screen was
 * rendered with (or last saw); `lastRefreshAt` when it last re-rendered.
 */
export function readPulse(
  pulse: HubPulse,
  seen: { lastData: string; lastRefreshAt: number; currentBuild: string },
  now: number,
): { refresh: boolean; newBuild: boolean } {
  const newBuild = seen.currentBuild !== "dev" && pulse.build !== "dev" && pulse.build !== seen.currentBuild;
  const refresh = pulse.data !== seen.lastData || now - seen.lastRefreshAt >= MAX_STALE_MS;
  return { refresh, newBuild };
}
