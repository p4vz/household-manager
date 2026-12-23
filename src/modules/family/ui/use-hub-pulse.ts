"use client";

import { useEffect, useRef } from "react";
import { isActive, pulseDelay, readPulse, type HubPulse } from "./pulse";

/** Fired on window when a check-in found hub data changed (the shopping board listens). */
export const HUB_CHANGED_EVENT = "hm:hub-changed";

type Handlers = {
  /** Data moved: re-render from the server. */
  onChange: () => void;
  /** A newer build is live. */
  onNewBuild?: (build: string) => void;
  /** A check-in reached the server (the page is alive). */
  onAlive?: () => void;
  /** The next check-in is this far away (the watchdog widens its stall window). */
  onGap?: (ms: number) => void;
  /** Skip check-ins (offline, an update waiting). */
  paused?: () => boolean;
};

/**
 * Checks the two hub indicators on the schedule in pulse.ts instead of
 * re-rendering on a timer. `initial` is the `data` the page was rendered
 * with, so a change made between the render and the first check is caught.
 */
export function useHubPulse(pulse: (input: Record<string, never>) => Promise<HubPulse>, initial: string, currentBuild: string, handlers: Handlers) {
  const h = useRef(handlers);
  // Each server render passes new function references; keep one schedule running across them.
  const call = useRef(pulse);
  useEffect(() => {
    h.current = handlers;
    call.current = pulse;
  });
  const seen = useRef({ lastData: initial, lastRefreshAt: 0 });
  // A fresh render arrived with new data: that is what the screen now shows.
  useEffect(() => {
    seen.current = { lastData: initial, lastRefreshAt: Date.now() };
  }, [initial]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastTouch = Date.now();
    let inFlight = false;

    const schedule = () => {
      clearTimeout(timer);
      if (stopped) return;
      const gap = pulseDelay(Date.now(), lastTouch);
      h.current.onGap?.(gap);
      timer = setTimeout(() => void check(), gap);
    };

    const check = async () => {
      if (stopped || inFlight) return;
      if (document.visibilityState !== "visible" || !navigator.onLine || h.current.paused?.()) return schedule();
      inFlight = true;
      try {
        const p = await call.current({});
        if (stopped) return;
        h.current.onAlive?.();
        const r = readPulse(p, { ...seen.current, currentBuild }, Date.now());
        if (r.newBuild) h.current.onNewBuild?.(p.build);
        if (r.refresh) {
          seen.current = { lastData: p.data, lastRefreshAt: Date.now() };
          window.dispatchEvent(new Event(HUB_CHANGED_EVENT));
          h.current.onChange();
        }
      } catch {
        // Offline or restarting: the watchdog decides what to do; try again on schedule.
      } finally {
        inFlight = false;
        schedule();
      }
    };

    const touched = () => {
      const wasIdle = !isActive(Date.now(), lastTouch);
      lastTouch = Date.now();
      // Someone walked up: check straight away, then at the busy rate.
      if (wasIdle) void check();
    };
    const visible = () => {
      if (document.visibilityState === "visible") void check();
    };
    const online = () => void check();

    window.addEventListener("pointerdown", touched, { capture: true });
    window.addEventListener("hm:kiosk-activity", touched);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", online);
    schedule();
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener("pointerdown", touched, { capture: true });
      window.removeEventListener("hm:kiosk-activity", touched);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", online);
    };
  }, [currentBuild]);
}
