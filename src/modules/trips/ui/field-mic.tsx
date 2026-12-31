"use client";

import { useEffect, useRef, useState } from "react";
import { useDictation } from "@/components/assistant/voice-photo";
import { spokenValue } from "../spoken";
import { setField } from "./set-field";

/** Never spoken: the browser's maker turns speech into text, and these are codes nobody should hear. */
const NEVER = ["confirmation", "documentNumber"];
const TYPES = ["text", "search", "number", "date"];

/** Only one field listens at a time. */
let stopOther: (() => void) | null = null;

/** The microphone on a form field. Finds the box it belongs to and stays away from lists, tick boxes and codes. */
export function FieldMic() {
  const at = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(false);
  const [missed, setMissed] = useState<string | null>(null);
  const box = () => at.current?.closest("[data-field]")?.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea") ?? null;
  const type = (el: HTMLInputElement | HTMLTextAreaElement) => (el instanceof HTMLTextAreaElement ? "text" : el.type);
  const d = useDictation((said) => {
    const el = box();
    if (!el) return;
    const value = spokenValue(type(el), el.value, said, new Date().toLocaleDateString("en-CA"));
    setMissed(value == null ? `Heard "${said}"` : null);
    if (value != null) setField(el, "maxLength" in el && el.maxLength > 0 ? value.slice(0, el.maxLength) : value);
  });
  useEffect(() => {
    queueMicrotask(() => {
      const el = box();
      setFits(Boolean(el && el.name && !NEVER.includes(el.name) && !el.readOnly && !el.disabled && TYPES.includes(type(el))));
    });
  }, []);
  const toggle = () => {
    if (d.listening) return d.stop();
    stopOther?.();
    stopOther = d.stop;
    setMissed(null);
    d.start();
  };
  return (
    <span ref={at} className="contents">
      {fits && d.supported ? (
        <button
          type="button"
          onClick={toggle}
          aria-pressed={d.listening}
          aria-label={d.listening ? "Stop voice typing" : "Speak instead of typing"}
          title={d.listening ? "Stop" : "Speak"}
          className={`absolute -top-1.5 right-0 grid size-6 place-items-center rounded-full text-xs hover:bg-muted ${d.listening ? "animate-pulse bg-red-600 text-white hover:bg-red-600" : ""}`}
        >
          {d.listening ? "■" : "🎤"}
        </button>
      ) : null}
      {d.error || missed ? <span role="alert" className="max-w-60 text-xs text-destructive">{d.error ?? missed}</span> : null}
    </span>
  );
}
