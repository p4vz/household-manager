/**
 * Self-recovery rules for the kitchen kiosk. Pure, so they are unit tested;
 * the timers live in useKioskWatchdog() (kiosk-shell.tsx).
 *
 * The kiosk checks in with the server (pulse.ts) and re-renders only when
 * something changed. Each fresh render brings a new `renderedAt`, and each
 * check-in that reaches the server counts as a sign of life. The watchdog
 * reloads the whole page when:
 *
 * - a re-render it asked for hasn't arrived within STALL_MS, or no sign of
 *   life has come for the expected gap between check-ins plus STALL_MS,
 *   while the server answers pings (a stuck router, a dead Server Action, a
 *   deploy that left the old page's code behind), or
 * - it is the nightly fresh start (NIGHTLY_HOUR, household time), which
 *   clears slow memory leaks on a screen that runs for weeks.
 *
 * Every full reload throws the browser out of full screen, so the watchdog
 * avoids them where it can. When the connection comes back after an outage
 * it only asks for fresh data (a soft refresh, no reload); if renders still
 * don't arrive, the stall rule reloads later.
 *
 * It never reloads while offline: a reload would only land on the offline
 * page. Instead it pings with backoff (15 s doubling to 5 min) and refreshes
 * once a ping succeeds. Reloads are capped at MAX_RELOADS per RELOAD_WINDOW_MS
 * so a broken server cannot put the screen into a reload loop.
 */
export const STALL_MS = 3 * 60_000;
export const PING_MIN_MS = 15_000;
export const PING_MAX_MS = 5 * 60_000;
export const MAX_RELOADS = 3;
export const RELOAD_WINDOW_MS = 15 * 60_000;
export const NIGHTLY_HOUR = 3;
/** A new deploy waits for the screen to be left alone this long before it loads... */
export const UPDATE_IDLE_MS = 60_000;
/** ...but never longer than this. */
export const UPDATE_MAX_WAIT_MS = 10 * 60_000;

export type WatchdogState = {
  /** Last sign of life: a fresh server render or a check-in that reached the server (client clock). */
  lastRenderAt: number;
  /** Set when a re-render was asked for; cleared when it arrives. */
  awaitingRenderSince?: number | null;
  /** How long the page may go without a sign of life (the check-in gap plus STALL_MS). */
  stallMs?: number;
  /** Ping results: whether the last ping reached the server. */
  online: boolean;
  /** Set when the screen went offline; cleared after the recovery reload. */
  offlineSince: number | null;
  /** Consecutive failed pings, for backoff. */
  failedPings: number;
  /** Times of recent watchdog reloads (kept in sessionStorage across reloads). */
  reloads: number[];
  /** When the page was loaded (client clock). */
  loadedAt: number;
};

export type Decision =
  | { action: "none" }
  | { action: "refresh"; reason: "back-online" }
  | { action: "reload"; reason: "stalled" | "nightly" }
  | { action: "wait"; reason: "offline" | "too-many-reloads" };

export function nextPingDelay(failedPings: number): number {
  return Math.min(PING_MAX_MS, PING_MIN_MS * 2 ** Math.max(0, failedPings));
}

/** Whether `now` is in the nightly fresh-start window and the page is older than that window. */
export function isNightlyReloadDue(now: number, loadedAt: number, hourInHousehold: number): boolean {
  return hourInHousehold === NIGHTLY_HOUR && now - loadedAt > 60 * 60_000;
}

export function decide(s: WatchdogState, now: number, hourInHousehold: number): Decision {
  if (!s.online) return { action: "wait", reason: "offline" };

  // Back online: fresh data without a reload (keeps full screen).
  if (s.offlineSince !== null) return { action: "refresh", reason: "back-online" };

  const recent = s.reloads.filter((t) => now - t < RELOAD_WINDOW_MS);
  const capped = recent.length >= MAX_RELOADS;

  let reason: "stalled" | "nightly" | null = null;
  const awaiting = s.awaitingRenderSince ?? null;
  if (now - s.lastRenderAt > (s.stallMs ?? STALL_MS) || (awaiting !== null && now - awaiting > STALL_MS)) reason = "stalled";
  else if (isNightlyReloadDue(now, s.loadedAt, hourInHousehold)) reason = "nightly";

  if (!reason) return { action: "none" };
  if (capped) return { action: "wait", reason: "too-many-reloads" };
  return { action: "reload", reason };
}

/**
 * A newer build is live. Loading it needs a full reload (which leaves full
 * screen), and Next.js would force one on the next background refresh at a
 * random moment anyway. So the kiosk stops refreshing and loads the new build
 * once nobody has touched the screen for UPDATE_IDLE_MS, or after
 * UPDATE_MAX_WAIT_MS at the latest.
 */
export function shouldApplyUpdate(noticedAt: number, lastTouchAt: number, now: number): boolean {
  return now - lastTouchAt >= UPDATE_IDLE_MS || now - noticedAt >= UPDATE_MAX_WAIT_MS;
}
