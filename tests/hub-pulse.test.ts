import { describe, expect, it } from "vitest";
import { isHubPath } from "@/core/kiosk/pulse";
import { ACTIVE_PULSE_MS, ACTIVE_WINDOW_MS, IDLE_PULSE_MS, MAX_STALE_MS, pulseDelay, readPulse } from "@/modules/family/ui/pulse";

const T0 = 1_000_000_000;

describe("hub pulse schedule", () => {
  it("checks often while the screen is in use and rarely when it is left alone", () => {
    expect(pulseDelay(T0, T0 - 10_000)).toBe(ACTIVE_PULSE_MS);
    expect(pulseDelay(T0, T0 - ACTIVE_WINDOW_MS)).toBe(IDLE_PULSE_MS);
    // Left alone, the gap is long enough for the server to go to sleep in between.
    expect(IDLE_PULSE_MS).toBeGreaterThan(10 * 60_000);
  });

  it("re-renders only when the data indicator moved, or after an hour", () => {
    const seen = { lastData: "a.1", lastRefreshAt: T0, currentBuild: "v1" };
    expect(readPulse({ data: "a.1", build: "v1" }, seen, T0 + 60_000)).toEqual({ refresh: false, newBuild: false });
    expect(readPulse({ data: "a.2", build: "v1" }, seen, T0 + 60_000)).toEqual({ refresh: true, newBuild: false });
    expect(readPulse({ data: "a.1", build: "v1" }, seen, T0 + MAX_STALE_MS)).toEqual({ refresh: true, newBuild: false });
  });

  it("reports a new build, but never for dev builds", () => {
    expect(readPulse({ data: "x", build: "v2" }, { lastData: "x", lastRefreshAt: T0, currentBuild: "v1" }, T0).newBuild).toBe(true);
    expect(readPulse({ data: "x", build: "v2" }, { lastData: "x", lastRefreshAt: T0, currentBuild: "dev" }, T0).newBuild).toBe(false);
    expect(readPulse({ data: "x", build: "dev" }, { lastData: "x", lastRefreshAt: T0, currentBuild: "v1" }, T0).newBuild).toBe(false);
  });

  it("moves the data indicator for the pages the hub shows, not for finance or settings", () => {
    for (const p of ["/kiosk", "/family", "/shopping", "/calendar", "/maintenance", "/maintenance/binder", "/trips"]) expect(isHubPath(p)).toBe(true);
    for (const p of ["/finance", "/finance/rewards", "/settings", "/", "/kioskish"]) expect(isHubPath(p)).toBe(false);
  });
});
