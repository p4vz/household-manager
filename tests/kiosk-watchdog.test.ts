import { describe, expect, it } from "vitest";
import {
  decide,
  MAX_RELOADS,
  nextPingDelay,
  PING_MAX_MS,
  PING_MIN_MS,
  shouldApplyUpdate,
  STALL_MS,
  UPDATE_IDLE_MS,
  UPDATE_MAX_WAIT_MS,
  type WatchdogState,
} from "@/modules/family/ui/watchdog";
import { IDLE_PULSE_MS } from "@/modules/family/ui/pulse";

const T0 = 1_000_000_000;
const base = (over: Partial<WatchdogState> = {}): WatchdogState => ({
  lastRenderAt: T0,
  online: true,
  offlineSince: null,
  failedPings: 0,
  reloads: [],
  loadedAt: T0,
  ...over,
});

describe("kiosk watchdog", () => {
  it("leaves a healthy page alone", () => {
    expect(decide(base(), T0 + 60_000, 14)).toEqual({ action: "none" });
  });

  it("reloads when fresh renders stop arriving", () => {
    expect(decide(base(), T0 + STALL_MS + 1, 14)).toEqual({ action: "reload", reason: "stalled" });
  });

  it("allows a quiet page the whole gap between check-ins, then reloads", () => {
    const quiet = base({ stallMs: IDLE_PULSE_MS + STALL_MS });
    expect(decide(quiet, T0 + IDLE_PULSE_MS, 14)).toEqual({ action: "none" });
    expect(decide(quiet, T0 + IDLE_PULSE_MS + STALL_MS + 1, 14)).toEqual({ action: "reload", reason: "stalled" });
  });

  it("reloads when a re-render it asked for never arrives, even while check-ins keep answering", () => {
    const asked = base({ stallMs: IDLE_PULSE_MS + STALL_MS, awaitingRenderSince: T0, lastRenderAt: T0 + STALL_MS });
    expect(decide(asked, T0 + STALL_MS, 14)).toEqual({ action: "none" });
    expect(decide(asked, T0 + STALL_MS + 1, 14)).toEqual({ action: "reload", reason: "stalled" });
  });

  it("never reloads while offline, however long renders have stopped", () => {
    expect(decide(base({ online: false, offlineSince: T0 }), T0 + 60 * 60_000, 14)).toEqual({ action: "wait", reason: "offline" });
  });

  it("only refreshes data (no reload, so full screen stays) when the connection comes back", () => {
    expect(decide(base({ offlineSince: T0 }), T0 + 10 * 60_000, 14)).toEqual({ action: "refresh", reason: "back-online" });
  });

  it("loads a new deploy once the screen is left alone, or after a cap", () => {
    expect(shouldApplyUpdate(T0, T0, T0 + 10_000)).toBe(false);
    expect(shouldApplyUpdate(T0, T0, T0 + UPDATE_IDLE_MS)).toBe(true);
    // Kept busy: still loads after the cap.
    const busy = T0 + UPDATE_MAX_WAIT_MS - 1000;
    expect(shouldApplyUpdate(T0, busy, T0 + UPDATE_MAX_WAIT_MS - 1)).toBe(false);
    expect(shouldApplyUpdate(T0, busy, T0 + UPDATE_MAX_WAIT_MS)).toBe(true);
  });

  it("caps reloads so a broken server cannot cause a reload loop", () => {
    const now = T0 + STALL_MS + 1;
    const reloads = Array.from({ length: MAX_RELOADS }, (_, i) => now - (i + 1) * 60_000);
    expect(decide(base({ reloads }), now, 14)).toEqual({ action: "wait", reason: "too-many-reloads" });
    // Old reloads fall out of the window.
    expect(decide(base({ reloads: reloads.map((t) => t - 60 * 60_000) }), now, 14)).toMatchObject({ action: "reload" });
  });

  it("starts fresh once a night, only if the page is over an hour old", () => {
    expect(decide(base({ lastRenderAt: T0 + 2 * 60 * 60_000 }), T0 + 2 * 60 * 60_000, 3)).toEqual({ action: "reload", reason: "nightly" });
    expect(decide(base({ loadedAt: T0, lastRenderAt: T0 + 30 * 60_000 }), T0 + 30 * 60_000, 3)).toEqual({ action: "none" });
  });

  it("backs off pings from 15 s to 5 min", () => {
    expect(nextPingDelay(0)).toBe(PING_MIN_MS);
    expect(nextPingDelay(1)).toBe(30_000);
    expect(nextPingDelay(3)).toBe(120_000);
    expect(nextPingDelay(20)).toBe(PING_MAX_MS);
  });
});
