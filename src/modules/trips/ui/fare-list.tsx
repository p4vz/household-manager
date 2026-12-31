import Link from "next/link";
import { SubmitButton } from "@/components/submit-button";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { nightsAway, type FareFind, type planFares } from "../api";
import { Field, inputCls } from "./form";
import { FIT_LABELS, fitVariant, formatDay } from "./format";

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;
type Action = (form: FormData) => Promise<void>;
type Props = {
  requestId: string;
  back: string;
  fares: Awaited<ReturnType<typeof planFares>>;
  limit: number | null;
  people: number;
  ready: boolean;
  busy: boolean;
  actions: { look: Action; watch: Action; hide: Action; around: Action; book: Action };
};

/** Flights for a plan that isn't a trip yet. They come first: too dear, and there is no trip. */
export function FareList({ requestId, back, fares, limit, people, ready, busy, actions }: Props) {
  const all = people === 1 ? "one" : `all ${people}`;
  const hidden = <><input type="hidden" name="id" value={requestId} /><input type="hidden" name="back" value={back} /></>;
  const verdict = () => {
    const c = fares.cheapest;
    if (!c) return null;
    if (limit == null) return `Cheapest now: ${usd(c.price)} for ${all}, to ${c.place}. Set the most you'd pay for flights and you'll hear only about fares under it.`;
    return c.price <= limit ? `Flights fit: from ${usd(c.price)} for ${all}, under your ${usd(limit)}.` : `Too expensive so far: the cheapest is ${usd(c.price)} for ${all}, over your ${usd(limit)}. The app keeps looking.`;
  };
  const row = (f: FareFind) => (
    <li key={f.id} className="space-y-2 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="font-medium">{f.place}{f.country && f.country !== f.place ? `, ${f.country}` : ""} {f.fit ? <Badge variant={fitVariant(f.fit)}>{FIT_LABELS[f.fit]}</Badge> : null}</p>
        <p className="tabular-nums"><span className="text-lg font-semibold">{usd(f.price)}</span>{f.usual && f.usual > f.price ? <span className="text-muted-foreground"> usually {usd(f.usual)}</span> : null}</p>
      </div>
      <p>
        {formatDay(f.leave)} to {formatDay(f.back)}, {nightsAway(f)} nights. {f.from} to {f.to}, {f.stops == null ? "stops not known" : f.stops === 0 ? "nonstop" : `${f.stops} stop${f.stops > 1 ? "s" : ""}`}{f.airline ? `, ${f.airline}` : ""}.
      </p>
      {f.why ? <p className="text-muted-foreground">{f.why}</p> : null}
      <p className="text-xs text-muted-foreground">
        {f.confirmed ? `Checked twice on Google Flights, for ${all}.` : "Seen once on Google, not confirmed yet."} Seen {formatDay(f.seenOn)}. <a className="underline" href={f.url} target="_blank" rel="noreferrer noopener">See it on Google Flights</a>
      </p>
      <div className="flex flex-wrap items-start gap-2">
        {busy ? null : <form action={actions.around}><input type="hidden" name="find" value={f.id} /><input type="hidden" name="back" value={back} /><SubmitButton pending="Starting…" className={buttonVariants({ size: "sm", variant: "outline" })}>Plan around it</SubmitButton></form>}
        <details>
          <summary className={`${buttonVariants({ size: "sm", variant: "outline" })} cursor-pointer list-none`}>We booked it</summary>
          <form action={actions.book} className="mt-2 flex flex-wrap items-end gap-2 rounded-md border p-3">
            <input type="hidden" name="find" value={f.id} /><input type="hidden" name="back" value={back} />
            <Field label="What you paid ($)"><input name="paid" type="number" min="0" step="0.01" defaultValue={f.price} className={`${inputCls} w-28`} /></Field>
            <Field label="Day you get there"><input name="arriveOn" type="date" required min={f.leave} max={f.back} defaultValue={f.leave} className={inputCls} /></Field>
            <SubmitButton pending="Making the trip…" className={buttonVariants({ size: "sm" })}>Make it a trip</SubmitButton>
            <p className="basis-full text-xs text-muted-foreground">The app then starts looking for hotels.</p>
          </form>
        </details>
        <form action={actions.hide}><input type="hidden" name="find" value={f.id} /><input type="hidden" name="back" value={back} /><Button size="sm" variant="ghost">Not this place</Button></form>
      </div>
    </li>
  );
  return (
    <Card id="fares">
      <CardHeader>
        <CardTitle>Flight deals</CardTitle>
        <CardDescription>{fares.looking}. {fares.on ? "The app looks by itself and sends a phone notification when a fare is good." : "Paused."}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {ready ? null : <p>Finding fares needs a free SerpApi key. <Link className="underline" href="/settings#trip-prices">Add it in Settings</Link>.</p>}
        {verdict() ? <p className="font-medium">{verdict()}</p> : null}
        {fares.lowest ? <p className="text-muted-foreground">Lowest so far {usd(fares.lowest.price)} on {formatDay(fares.lowest.on)}.</p> : null}
        {fares.error ? <p role="alert" className="text-destructive">Last look: {fares.error}</p> : null}
        {ready && !fares.lastTriedOn ? <p role="status">The first look is running or about to start.</p> : null}
        <ul className="divide-y">{fares.finds.slice(0, 4).map(row)}</ul>
        {fares.finds.length > 4 ? <details><summary className="cursor-pointer">More fares ({fares.finds.length - 4})</summary><ul className="divide-y">{fares.finds.slice(4).map(row)}</ul></details> : null}
        <div className="flex flex-wrap gap-2">
          {ready && fares.on ? <form action={actions.look}>{hidden}<SubmitButton pending="Looking, up to a minute…" className={buttonVariants({ size: "sm", variant: "outline" })}>Look now</SubmitButton></form> : null}
          <form action={actions.watch}>{hidden}<input type="hidden" name="on" value={fares.on ? "no" : "yes"} /><Button size="sm" variant="ghost">{fares.on ? "Pause" : "Watch again"}</Button></form>
        </div>
      </CardContent>
    </Card>
  );
}
