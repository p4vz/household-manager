/**
 * Fullscreen API with the webkit-prefixed fallback (older Samsung Internet
 * and Safari). Browser-only; every function is safe to call during SSR.
 */
type FsDocument = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void> | void };
type FsElement = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };

/** Set by Kitchen mode; the kiosk then restores full screen on the next tap after a reload. */
export const KITCHEN_FULLSCREEN_KEY = "hm-kitchen-fullscreen";

export function fullscreenSupported(): boolean {
  if (typeof document === "undefined") return false;
  const el = document.documentElement as FsElement;
  return typeof el.requestFullscreen === "function" || typeof el.webkitRequestFullscreen === "function";
}

/**
 * True when something other than the Fullscreen API keeps the page full
 * screen: the installed Kitchen app (public/kiosk.webmanifest, display
 * "fullscreen") or Fully Kiosk Browser. That survives reloads, so the full
 * screen button isn't needed.
 */
export function appManagesFullscreen(): boolean {
  if (typeof window === "undefined") return false;
  if ("fully" in window) return true;
  try {
    return window.matchMedia("(display-mode: fullscreen)").matches;
  } catch {
    return false;
  }
}

/**
 * Events that count as a user gesture for requestFullscreen. On a touch
 * screen pointerdown does NOT (only a mouse's does): the browser grants it
 * on the finger lifting (pointerup, touchend, click), or on a key press.
 */
export const FULLSCREEN_GESTURE_EVENTS = ["pointerup", "touchend", "click", "keydown"] as const;

export function isFullscreen(): boolean {
  if (typeof document === "undefined") return false;
  const d = document as FsDocument;
  return Boolean(d.fullscreenElement ?? d.webkitFullscreenElement);
}

/** Must run inside a tap or click. Resolves false when the browser says no. */
export async function enterFullscreen(): Promise<boolean> {
  if (!fullscreenSupported() || isFullscreen()) return isFullscreen();
  const el = document.documentElement as FsElement;
  try {
    if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: "hide" });
    else await el.webkitRequestFullscreen?.();
    return true;
  } catch {
    return false;
  }
}

export async function exitFullscreen(): Promise<void> {
  if (!isFullscreen()) return;
  const d = document as FsDocument;
  try {
    if (d.exitFullscreen) await d.exitFullscreen();
    else await d.webkitExitFullscreen?.();
  } catch {
    // Already out (the user pressed Esc or Back).
  }
}

export function rememberKitchenFullscreen(on: boolean) {
  try {
    if (on) localStorage.setItem(KITCHEN_FULLSCREEN_KEY, "1");
    else localStorage.removeItem(KITCHEN_FULLSCREEN_KEY);
  } catch {
    // Storage blocked: full screen just won't come back by itself after a reload.
  }
}

export function wantsKitchenFullscreen(): boolean {
  try {
    return localStorage.getItem(KITCHEN_FULLSCREEN_KEY) === "1";
  } catch {
    return false;
  }
}
