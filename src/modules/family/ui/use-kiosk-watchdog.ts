"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_RELOADS, RELOAD_WINDOW_MS, STALL_MS } from "./watchdog";
import { decide, nextPingDelay, type WatchdogState } from "./watchdog";

const CHECK_MS = 15_000;
const STORE_KEY = "hm-kiosk-reloads";
/** A static file on the app server; not cached by the service worker. */
const PING_URL = "/kiosk.webmanifest";

function loadReloads(): number[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(STORE_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "number") : [];
  } catch {
    return [];
  }
}

function saveReloads(list: number[]) {
  try {
    sessionStorage.setItem(STORE_KEY, JSON.stringify(list.slice(-10)));
  } catch {
    // Private mode or storage off: the cap then only lasts for this page.
  }
}

async function ping(): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const res = await fetch(`${PING_URL}?ping=${Date.now()}`, { cache: "no-store", signal: ctrl.signal, credentials: "omit" });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function hourIn(tz: string, at: Date): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(at));
}

/**
 * Keeps the kitchen screen alive without anyone touching it (see watchdog.ts
 * for the rules). `renderedAt` changes on every fresh server render;
 * `refresh` asks for fresh data without reloading. Returns whether the
 * screen is offline (for a small notice in the header), `keepAlive` for when
 * the shell holds refreshes on purpose while the server is reachable, and
 * `reloadForUpdate` to load a new deploy (counted against the reload cap).
 */
export function useKioskWatchdog(
  renderedAt: number,
  tz: string,
  refresh: () => void,
): { offline: boolean; keepAlive: () => void; reloadForUpdate: () => boolean; expectRender: () => void; expectGap: (ms: number) => void } {
  const [offline, setOffline] = useState(false);
  const state = useRef<WatchdogState | null>(null);
  const nextPingAt = useRef(0);
  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  const keepAlive = useCallback(() => {
    if (state.current) state.current.lastRenderAt = Date.now();
  }, []);

  /** A re-render was asked for: it must arrive within STALL_MS. */
  const expectRender = useCallback(() => {
    if (state.current) state.current.awaitingRenderSince ??= Date.now();
  }, []);

  /** The next check-in is `ms` away: silence until then plus STALL_MS is normal. */
  const stallWindow = useRef(STALL_MS);
  const expectGap = useCallback((ms: number) => {
    stallWindow.current = ms + STALL_MS;
    if (state.current) state.current.stallMs = stallWindow.current;
  }, []);

  const reloadForUpdate = useCallback(() => {
    const s = state.current;
    if (!s) return false;
    const now = Date.now();
    if (s.reloads.filter((t) => now - t < RELOAD_WINDOW_MS).length >= MAX_RELOADS) return false;
    s.reloads = [...s.reloads, now];
    saveReloads(s.reloads);
    console.warn("[kiosk] loading a new deploy");
    return true;
  }, []);

  // A new server render: the page is alive, and any re-render asked for has arrived.
  useEffect(() => {
    if (state.current) {
      state.current.lastRenderAt = Date.now();
      state.current.awaitingRenderSince = null;
    }
  }, [renderedAt]);

  useEffect(() => {
    const now = Date.now();
    state.current = { lastRenderAt: now, online: true, offlineSince: null, failedPings: 0, reloads: loadReloads(), loadedAt: now, awaitingRenderSince: null, stallMs: stallWindow.current };
    let stopped = false;
    let reloading = false;

    const markOffline = () => {
      const s = state.current!;
      if (s.online) {
        s.online = false;
        s.offlineSince ??= Date.now();
        setOffline(true);
      }
    };

    const markOnline = () => {
      const s = state.current!;
      s.online = true;
      s.failedPings = 0;
      setOffline(false);
    };

    const check = async () => {
      if (stopped || reloading) return;
      const s = state.current!;
      const t = Date.now();
      // The page only refreshes while on screen; a sleeping display is not a stall.
      if (document.visibilityState !== "visible") {
        s.lastRenderAt = t;
        s.awaitingRenderSince = null;
        return;
      }

      // Offline: only ping, on a backoff schedule.
      if (!s.online) {
        if (t < nextPingAt.current) return;
        if (await ping()) markOnline();
        else {
          s.failedPings += 1;
          nextPingAt.current = Date.now() + nextPingDelay(s.failedPings);
          return;
        }
      }

      let d = decide(s, Date.now(), hourIn(tz, new Date()));
      // Before reloading a stalled page, make sure the server is there.
      if (d.action === "reload" && d.reason === "stalled" && !(await ping())) {
        markOffline();
        nextPingAt.current = Date.now() + nextPingDelay(0);
        d = { action: "wait", reason: "offline" };
      }
      if (d.action === "refresh") {
        // Back online: new data, same page (full screen survives).
        s.offlineSince = null;
        s.lastRenderAt = Date.now();
        s.awaitingRenderSince = Date.now();
        console.warn("[kiosk] back online: refreshing");
        refreshRef.current();
        return;
      }
      if (d.action !== "reload" || stopped) return;
      reloading = true;
      s.reloads = [...s.reloads, Date.now()];
      saveReloads(s.reloads);
      console.warn(`[kiosk] watchdog reload: ${d.reason}`);
      window.location.reload();
    };

    const interval = setInterval(() => void check(), CHECK_MS);
    const onOffline = () => markOffline();
    const onOnline = () => {
      nextPingAt.current = 0;
      void check();
    };
    // Code left behind by a new deploy fails to load: treat the page as stalled.
    const onError = (e: ErrorEvent | PromiseRejectionEvent) => {
      const reason = "reason" in e ? e.reason : e.error;
      const text = `${reason?.name ?? ""} ${reason?.message ?? (e as ErrorEvent).message ?? ""}`;
      if (/ChunkLoadError|Loading chunk|dynamically imported module|Failed to find Server Action/i.test(text) && state.current) {
        state.current.lastRenderAt = 0;
      }
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onError);
    return () => {
      stopped = true;
      clearInterval(interval);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onError);
    };
  }, [tz]);

  return { offline, keepAlive, reloadForUpdate, expectRender, expectGap };
}
