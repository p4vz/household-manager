"use client";

import { useEffect, useRef, useState } from "react";
import { findRedactions, pad, type Box, type OcrWord, type RedactNames } from "./redact-card";

/** Longest side of the stored picture (front and back together). */
const OUT_MAX = 900;
/** Photos are read and covered at this size: enough for OCR, small enough for a phone. */
const WORK_MAX = 1600;

type Side = { canvas: HTMLCanvasElement; auto: Box[]; manual: Box[] };

export type RedactedCard = {
  /** Front and back, covered, side by side or stacked: the picture kept for the account. */
  picture: Blob;
  /** The covered front alone (what "Add a card" sends to Claude to read the card's name). */
  front: Blob;
};

async function toCanvas(file: File): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, WORK_MAX / Math.max(bitmap.width, bitmap.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bitmap.width * scale);
  c.height = Math.round(bitmap.height * scale);
  c.getContext("2d")!.drawImage(bitmap, 0, 0, c.width, c.height);
  bitmap.close();
  return c;
}

type TessWord = { text: string; bbox: Box };
type TessData = { blocks?: { paragraphs?: { lines?: { words?: TessWord[] }[] }[] }[] | null };

/** Words with their boxes and line numbers, read on this device. */
async function readWords(canvas: HTMLCanvasElement): Promise<OcrWord[]> {
  const { createWorker, OEM } = await import("tesseract.js");
  const worker = await createWorker("eng", OEM.LSTM_ONLY, { workerPath: "/ocr/worker.min.js", corePath: "/ocr/core", langPath: "/ocr/lang", workerBlobURL: false });
  try {
    const { data } = (await worker.recognize(canvas, {}, { blocks: true })) as unknown as { data: TessData };
    const out: OcrWord[] = [];
    let line = 0;
    for (const b of data.blocks ?? []) for (const p of b.paragraphs ?? []) for (const l of p.lines ?? []) {
      for (const w of l.words ?? []) out.push({ text: w.text, bbox: w.bbox, line });
      line++;
    }
    return out;
  } finally {
    await worker.terminate();
  }
}

function paint(side: Side, target: HTMLCanvasElement) {
  target.width = side.canvas.width;
  target.height = side.canvas.height;
  const g = target.getContext("2d")!;
  g.drawImage(side.canvas, 0, 0);
  g.fillStyle = "#000";
  for (const b of [...side.auto, ...side.manual]) g.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
}

function covered(side: Side): HTMLCanvasElement {
  const c = document.createElement("canvas");
  paint(side, c);
  return c;
}

function toJpeg(c: HTMLCanvasElement): Promise<Blob> {
  // Re-encoding also drops the photo's metadata (location, camera).
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not save the picture"))), "image/jpeg", 0.85));
}

function scaled(c: HTMLCanvasElement, max: number): HTMLCanvasElement {
  const s = Math.min(1, max / Math.max(c.width, c.height));
  const out = document.createElement("canvas");
  out.width = Math.round(c.width * s);
  out.height = Math.round(c.height * s);
  out.getContext("2d")!.drawImage(c, 0, 0, out.width, out.height);
  return out;
}

/** Front above back, on white, at most OUT_MAX on the long side. */
function compose(sides: HTMLCanvasElement[]): HTMLCanvasElement {
  const w = 600;
  const parts = sides;
  const heights = parts.map((p) => Math.round((p.height * w) / p.width));
  const out = document.createElement("canvas");
  out.width = w;
  out.height = heights.reduce((a, b) => a + b, 0) + 10 * (parts.length - 1);
  const g = out.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, out.width, out.height);
  let y = 0;
  parts.forEach((p, i) => {
    g.drawImage(p, 0, y, w, heights[i]);
    y += heights[i] + 10;
  });
  return scaled(out, OUT_MAX);
}

function SideEditor({ label, side, onChange }: { label: string; side: Side; onChange: (manual: Box[]) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (ref.current) paint(side, ref.current);
  }, [side]);

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * side.canvas.width, y: ((e.clientY - r.top) / r.height) * side.canvas.height };
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{label}</span>
        {side.manual.length ? (
          <button type="button" className="underline" onClick={() => onChange(side.manual.slice(0, -1))}>
            Undo my last box
          </button>
        ) : null}
      </div>
      <canvas
        ref={ref}
        className="w-full touch-none rounded border"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          setDrag(point(e));
        }}
        onPointerUp={(e) => {
          if (!drag) return;
          const p = point(e);
          setDrag(null);
          const b = { x0: Math.min(drag.x, p.x), y0: Math.min(drag.y, p.y), x1: Math.max(drag.x, p.x), y1: Math.max(drag.y, p.y) };
          if (b.x1 - b.x0 > 6 && b.y1 - b.y0 > 6) onChange([...side.manual, b]);
        }}
      />
    </div>
  );
}

/**
 * Covers a card photo before it leaves the device. The member picks the
 * front and, if they like, the back; numbers, codes and last names found on
 * them are covered with solid boxes, and the member drags across anything
 * that was missed. Nothing is uploaded until they press the button.
 */
export function CardRedactor({
  last4,
  names,
  busy,
  actionLabel,
  onDone,
}: {
  last4: string | null;
  names: RedactNames;
  busy?: boolean;
  actionLabel: string;
  onDone: (card: RedactedCard) => void;
}) {
  const [front, setFront] = useState<Side | null>(null);
  const [back, setBack] = useState<Side | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load(file: File | undefined, set: (s: Side | null) => void, label: string) {
    if (!file) return set(null);
    setError(null);
    setReading(`Reading the ${label} on this device…`);
    try {
      const canvas = await toCanvas(file);
      let auto: Box[] = [];
      try {
        const words = await readWords(canvas);
        auto = findRedactions(words, last4, names).map((b) => pad(b, Math.max(4, canvas.width / 200)));
      } catch {
        setError("Couldn't read the text on this device. Drag across every number and last name to cover them.");
      }
      set({ canvas, auto, manual: [] });
    } catch {
      setError("Could not open that picture. Try a JPEG or PNG.");
      set(null);
    } finally {
      setReading(null);
    }
  }

  async function finish() {
    if (!front) return;
    const sides = [covered(front), ...(back ? [covered(back)] : [])];
    onDone({ picture: await toJpeg(compose(sides)), front: await toJpeg(scaled(sides[0], OUT_MAX)) });
  }

  const pickClass = "block w-full text-xs";
  return (
    <div className="space-y-3 text-sm">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="text-xs text-muted-foreground">Photo of the front</span>
          <input type="file" accept="image/jpeg,image/png,image/webp,image/heic" className={pickClass} disabled={busy} onChange={(e) => load(e.target.files?.[0], setFront, "front")} />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-muted-foreground">Photo of the back (optional)</span>
          <input type="file" accept="image/jpeg,image/png,image/webp,image/heic" className={pickClass} disabled={busy} onChange={(e) => load(e.target.files?.[0], setBack, "back")} />
        </label>
      </div>
      {reading ? <p className="text-xs text-muted-foreground">{reading}</p> : null}
      {front || back ? (
        <>
          <p className="text-xs text-muted-foreground">
            Black boxes cover the numbers, codes and last names found. Check both sides: drag across anything still readable
            (security code, card number except the last 4, member numbers, last names). Only the covered picture is saved.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {front ? <SideEditor label="Front" side={front} onChange={(manual) => setFront({ ...front, manual })} /> : null}
            {back ? <SideEditor label="Back" side={back} onChange={(manual) => setBack({ ...back, manual })} /> : null}
          </div>
        </>
      ) : null}
      <div className="flex items-center gap-3">
        <button type="button" className="rounded border px-3 py-1" disabled={!front || busy || Boolean(reading)} onClick={finish}>
          {actionLabel}
        </button>
        {error ? <span className="text-xs text-destructive">{error}</span> : null}
      </div>
    </div>
  );
}
