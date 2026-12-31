"use client";

import { useState } from "react";
import { SubmitButton } from "@/components/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { readConfirmation } from "../booking";
import { Field, inputCls, textareaCls } from "./form";

type Props = {
  action: (form: FormData) => Promise<void>;
  id: string;
  back: string;
  submit: string;
  /** A backup needs its own name and has to be free to cancel. */
  backup?: boolean;
  start?: { provider?: string | null; confirmation?: string | null; cost?: number | null; freeCancelUntil?: string | null; paidWithAccountId?: string | null };
  cards?: { accountId: string; name: string }[];
};

/** Booking details, filled in by hand or from a pasted confirmation that is read here and never sent. */
export function BookingForm({ action, id, back, submit, backup, start, cards }: Props) {
  const [v, setV] = useState({ confirmation: start?.confirmation ?? "", cost: start?.cost != null ? String(start.cost) : "", freeCancelUntil: start?.freeCancelUntil ?? "" });
  const [note, setNote] = useState<string | null>(null);

  const read = (text: string) => {
    if (!text.trim()) return setNote(null);
    const r = readConfirmation(text);
    const found = [r.confirmation && "the confirmation code", r.cost != null && "the price", r.freeCancelUntil && "the free cancellation date"].filter(Boolean);
    setV((old) => ({ confirmation: r.confirmation ?? old.confirmation, cost: r.cost != null ? String(r.cost) : old.cost, freeCancelUntil: r.freeCancelUntil ?? old.freeCancelUntil }));
    setNote(found.length ? `Found ${found.join(", ")}. Check before saving.` : "Nothing recognized. Fill it in below.");
  };
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV((old) => ({ ...old, [k]: e.target.value }));

  return (
    <div className="mt-2 space-y-3">
      {/* Outside the form and without a name, so the pasted text is never submitted. */}
      <Field label="Paste the confirmation email (optional). It is read on this device and not saved.">
        <textarea className={textareaCls} onChange={(e) => read(e.target.value)} />
      </Field>
      {note ? <p role="status" className="text-sm">{note}</p> : null}
      <form action={action} className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="back" value={back} />
        {backup ? <Field label="What it is"><input name="title" required maxLength={200} placeholder="Hotel Falken" className={`${inputCls} w-44`} /></Field> : null}
        <Field label="Booked with"><input name="provider" maxLength={120} defaultValue={start?.provider ?? ""} className={`${inputCls} w-36`} /></Field>
        <Field label="Confirmation"><input name="confirmation" maxLength={100} value={v.confirmation} onChange={set("confirmation")} className={`${inputCls} w-32`} /></Field>
        <Field label="Total ($)"><input name="cost" type="number" min="0" step="0.01" value={v.cost} onChange={set("cost")} className={`${inputCls} w-28`} /></Field>
        <Field label="Free to cancel until"><input name="freeCancelUntil" type="date" required={backup} value={v.freeCancelUntil} onChange={set("freeCancelUntil")} className={inputCls} /></Field>
        {cards ? (
          <Field label="Paid with">
            <select name="paidWithAccountId" defaultValue={start?.paidWithAccountId ?? ""} className={inputCls}>
              <option value="">Not paid yet</option>
              {cards.map((c) => <option key={c.accountId} value={c.accountId}>{c.name}</option>)}
            </select>
          </Field>
        ) : null}
        <SubmitButton pending="Saving…" className={buttonVariants({ size: "sm" })}>{submit}</SubmitButton>
      </form>
    </div>
  );
}
