"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { screenDelete, screenGet, screenKeys, screenPut } from "./screen-store";

export type SlideshowSource = {
  ids: (input: Record<string, never>) => Promise<string[]>;
  photo: (input: { id: string }) => Promise<string | null>;
};

/** How long each photo stays up. */
const SLIDE_MS = 12_000;
const IDS_KEY = "slideshow:ids";
const PHOTO_PREFIX = "slideshow:photo:";

/**
 * The photo list, from this screen's own copy while the hub data it was
 * saved with (`rev`, the pulse's `data`) is still current; else from the
 * server, dropping copies of photos no longer in the list.
 */
async function loadIds(source: SlideshowSource, rev: string): Promise<string[]> {
  const kept = await screenGet<{ rev: string; ids: string[] }>(IDS_KEY);
  if (kept && kept.rev === rev && Array.isArray(kept.ids)) return kept.ids;
  const ids = await source.ids({});
  await screenPut(IDS_KEY, { rev, ids });
  const keep = new Set(ids.map((id) => PHOTO_PREFIX + id));
  for (const k of await screenKeys(PHOTO_PREFIX)) if (!keep.has(k)) await screenDelete(k);
  return ids;
}

/** A photo from this screen's copy, fetched once from the server the first time. */
async function loadPhoto(source: SlideshowSource, id: string): Promise<string | null> {
  const kept = await screenGet<string>(PHOTO_PREFIX + id);
  if (typeof kept === "string") return kept;
  const url = await source.photo({ id });
  if (url) await screenPut(PHOTO_PREFIX + id, url);
  return url;
}

function shuffled<T>(list: T[]): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * The kitchen screen asleep in Timeout mode: the chosen photos one after
 * another, in a shuffled order, cross-fading, with a small clock. Covers the
 * whole screen so the waking tap presses nothing underneath. Shows
 * `fallback` (the dark cover) until the first photo arrives, or when there
 * are none. Each photo is downloaded once and kept on the screen
 * (screen-store.ts), so a night of slides costs the server nothing.
 */
export function SleepSlideshow({ source, rev, clock, fallback }: { source: SlideshowSource; rev: string; clock: string; fallback: ReactNode }) {
  const [order, setOrder] = useState<string[] | null>(null);
  const [index, setIndex] = useState(0);
  const [shown, setShown] = useState<{ a: string | null; b: string | null; front: "a" | "b" }>({ a: null, b: null, front: "a" });
  // A re-render passes fresh action references; keep the show running across that.
  const src = useRef(source);
  useEffect(() => {
    src.current = source;
  }, [source]);

  const revAtStart = useRef(rev);
  useEffect(() => {
    let stop = false;
    loadIds(src.current, revAtStart.current)
      .then((ids) => !stop && setOrder(shuffled(ids)))
      .catch(() => !stop && setOrder([]));
    return () => {
      stop = true;
    };
  }, []);

  // Load the photo for this step, then fade it in over the previous one.
  useEffect(() => {
    if (!order || order.length === 0) return;
    let stop = false;
    const id = order[index % order.length];
    loadPhoto(src.current, id)
      .then((url) => {
        if (stop || !url) return;
        const img = new Image();
        img.onload = () => !stop && setShown((s) => (s.front === "a" ? { ...s, b: url, front: "b" } : { ...s, a: url, front: "a" }));
        img.src = url;
      })
      .catch(() => undefined);
    const next = setTimeout(() => !stop && setIndex((i) => i + 1), SLIDE_MS);
    return () => {
      stop = true;
      clearTimeout(next);
    };
  }, [order, index]);

  if (!order || order.length === 0 || (!shown.a && !shown.b)) return <>{fallback}</>;
  return (
    <div className="fixed inset-0 z-50 bg-black" aria-label="Tap to wake">
      {(["a", "b"] as const).map((k) =>
        shown[k] ? (
          // eslint-disable-next-line @next/next/no-img-element -- a decrypted data: URL, not a static asset
          <img
            key={k}
            src={shown[k]!}
            alt=""
            className="absolute inset-0 h-full w-full object-contain transition-opacity duration-[1500ms]"
            style={{ opacity: shown.front === k ? 1 : 0 }}
          />
        ) : null,
      )}
      <div className="absolute bottom-4 right-6 rounded-xl bg-black/40 px-3 py-1 text-4xl font-light tabular-nums text-white/90">{clock}</div>
    </div>
  );
}
