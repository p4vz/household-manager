"use client";

import { startTransition, useActionState, useRef, useState } from "react";
import { CardRedactor, type RedactedCard } from "./card-redactor";
import type { RedactNames } from "./redact-card";

type State =
  | null
  | { ok: true; product: string; confidence: "high" | "medium" | "low"; hasTerms: boolean }
  | { ok: false; error: string };

const input = "w-full rounded border bg-transparent px-2 py-1";

/**
 * Add a card just opened: a photo of the front (number covered), who owns
 * it, and optionally a nickname and the last 4 digits. Numbers, codes and
 * last names are covered on this device first (see card-redactor.tsx): the
 * covered front goes to Claude to read the card's name, and the covered
 * front and back are kept as the card's picture.
 */
export function NewCardFromPhoto({
  action,
  owners,
  defaultOwner,
  disabled,
  names,
}: {
  action: (prev: State, form: FormData) => Promise<State>;
  owners: { value: string; label: string }[];
  defaultOwner: string;
  disabled?: boolean;
  names: RedactNames;
}) {
  const [state, run, pending] = useActionState(action, null);
  const [localError, setLocalError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const [last4, setLast4] = useState("");

  function submit(card: RedactedCard) {
    setLocalError(null);
    if (!formRef.current) return;
    const form = new FormData(formRef.current);
    form.set("file", new File([card.front], "card-front.jpg", { type: "image/jpeg" }));
    form.set("picture", new File([card.picture], "card.jpg", { type: "image/jpeg" }));
    startTransition(() => run(form));
  }

  const error = localError ?? (state && !state.ok ? state.error : null);
  return (
    <form ref={formRef} onSubmit={(e) => e.preventDefault()} className="grid gap-3 rounded-xl border p-4 text-sm sm:grid-cols-2">
      <div className="space-y-1 sm:col-span-2">
        <h2 className="text-lg font-semibold">Add a card you just opened</h2>
        <p className="text-xs text-muted-foreground">
          Take a photo of the front (and the back, if you like). Numbers, the security code and last names are covered with
          black boxes on this device before anything is sent. Claude reads the bank and card name from the covered front,
          adds the card here and to Rewards, and shows its current benefits. When bank sync later finds the card, it joins
          this one by its last 4 digits. The last 4 digits are never sent to the AI.
        </p>
      </div>
      <label className="space-y-1">
        <span className="text-xs text-muted-foreground">Owner</span>
        <select name="owner" defaultValue={defaultOwner} className={input} disabled={disabled || pending}>
          {owners.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </label>
      <label className="space-y-1">
        <span className="text-xs text-muted-foreground">Nickname (optional)</span>
        <input name="nickname" maxLength={80} placeholder="e.g. Travel card" className={input} disabled={disabled || pending} />
      </label>
      <label className="space-y-1">
        <span className="text-xs text-muted-foreground">Last 4 digits (optional)</span>
        <input name="last4" inputMode="numeric" pattern="\d{4}" maxLength={4} placeholder="1234" className={input} disabled={disabled || pending} value={last4} onChange={(e) => setLast4(e.target.value.replace(/\D/g, "").slice(0, 4))} />
      </label>
      <div className="sm:col-span-2">
        <CardRedactor
          last4={/^\d{4}$/.test(last4) ? last4 : null}
          names={names}
          busy={disabled || pending}
          actionLabel={pending ? "Reading the card…" : "Add card"}
          onDone={submit}
        />
      </div>
      <div className="flex items-center gap-3 sm:col-span-2">
        {error ? <span className="text-destructive">{error}</span> : null}
        {state?.ok ? (
          <span className="text-success">
            Added {state.product}
            {state.confidence !== "high" ? " (check the name is right)" : ""}.
            {state.hasTerms ? " Its benefits are below." : " Looking up its benefits now; they appear here within a few minutes."}
          </span>
        ) : null}
      </div>
    </form>
  );
}
