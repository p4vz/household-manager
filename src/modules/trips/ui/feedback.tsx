"use client";

import { useRef, useState, useTransition } from "react";
import { buttonVariants } from "@/components/ui/button";
import type { Feedback } from "../ai-plan";
import { Field, textareaCls } from "./form";
import { alreadySays, fillField, inFormWords } from "./set-field";

type Said = { from: "family" | "planner"; text: string };
type Props = {
  /** Gets the form as it stands and what was said, and answers. Saves nothing. */
  ask: (form: FormData) => Promise<Feedback | { error: string }>;
  about: "trip" | "tastes";
  label: string;
  names: Record<string, string>;
};

const shown = (field: string, value: string) => (["budget", "maxFare"].includes(field) ? `$${Number(value).toLocaleString("en-US")}` : value);

/** Quick AI feedback on a form that isn't sent yet, back and forth, with changes to take over one by one. */
export function FormFeedback({ ask, about, label, names }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [said, setSaid] = useState<Said[]>([]);
  const [last, setLast] = useState<(Omit<Feedback, "fill"> & { fill: { field: string; value: string; words: string }[] }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [used, setUsed] = useState<string[]>([]);
  const [busy, start] = useTransition();
  const answer = () => root.current?.querySelector<HTMLTextAreaElement>("textarea[data-answer]");

  const go = () => {
    const form = root.current?.closest("form");
    if (!form) return;
    const mine = answer()?.value.trim() ?? "";
    const talk: Said[] = mine ? [...said, { from: "family", text: mine }] : said;
    const data = new FormData(form);
    for (const k of [...data.keys()]) if (k.startsWith("$") || k === "answer") data.delete(k);
    data.set("feedbackAbout", about);
    data.set("said", JSON.stringify(talk.slice(-10)));
    setError(null);
    start(async () => {
      const r = await ask(data).catch(() => ({ error: "That didn't go through. Try again." }));
      if ("error" in r) return setError(r.error);
      setSaid([...talk, { from: "planner", text: [r.reply, ...r.questions].join("\n") }]);
      setLast({ ...r, fill: r.fill.filter((f) => !alreadySays(form, f.field, f.value)).map((f) => ({ ...f, words: shown(f.field, inFormWords(form, f.field, f.value)) })) });
      setUsed([]);
      const box = answer();
      if (box) box.value = "";
    });
  };
  const take = (field: string, value: string) => {
    const form = root.current?.closest("form");
    if (form && fillField(form, field, value)) setUsed((u) => [...u, field]);
    else setError(`"${shown(field, value)}" doesn't fit ${names[field] ?? field}. Fill it in by hand.`);
  };

  return (
    <div ref={root} className="space-y-3 rounded-md border border-dashed p-3 text-sm">
      {last ? (
        <div className="space-y-2" role="status">
          {said.filter((s) => s.from === "family").slice(-1).map((s) => <p key={s.text} className="text-muted-foreground">You: {s.text}</p>)}
          <p>{last.reply}</p>
          {last.questions.length ? <ul className="list-disc space-y-1 pl-5">{last.questions.map((q) => <li key={q}>{q}</li>)}</ul> : null}
          {last.fill.length ? (
            <ul className="space-y-1">
              {last.fill.map((f) => (
                <li key={f.field} className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1"><strong className="font-medium">{names[f.field] ?? f.field}:</strong> {f.words}</span>
                  {used.includes(f.field) ? <span className="text-muted-foreground">Filled in</span> : <button type="button" className={buttonVariants({ size: "sm", variant: "outline" })} onClick={() => take(f.field, f.value)}>Use this</button>}
                </li>
              ))}
            </ul>
          ) : null}
          <Field label="Answer, or ask something">
            <textarea data-answer name="answer" maxLength={1000} className={`${textareaCls} w-full`} />
          </Field>
        </div>
      ) : null}
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
      <button type="button" disabled={busy} aria-busy={busy} onClick={go} className={buttonVariants({ size: "sm", variant: "outline" })}>
        {busy ? "Reading…" : last ? "Send" : label}
      </button>
      {last ? null : <p className="text-xs text-muted-foreground">Nothing is saved or started. You can go back and forth as often as you like.</p>}
    </div>
  );
}
