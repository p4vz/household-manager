import { SubmitButton } from "@/components/submit-button";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { EarnAdvice } from "@/modules/finance/api";
import { formatMoney } from "@/lib/utils";
import { lengthNote, leaveFor, pricesFit, routeCosts, routeNights, routeTravelHours, vetKey, type CardPerks, type PlanBrief, type SavedRoute } from "../api";
import { Field, inputCls } from "./form";
import { FIRMNESS_LABELS, FIT_LABELS, ITINERARY_ICONS, WALKING_LABELS, fitVariant, formatDay, mapUrl } from "./format";
import { PointsUses } from "./points-uses";

type Action = (f: FormData) => Promise<void>;
const BASIS = { checked: "Checked", seen: "Seen on a page", guess: "Guess" } as const;

/** A name with its page. Without one, a map link and a plain note that nobody confirmed it. */
function Place({ name, near, route }: { name: string; near: string; route: SavedRoute }) {
  const v = route.vetted?.[vetKey(name)];
  return (
    <>
      <a className="underline decoration-dotted" href={v?.url || mapUrl(name, near)} target="_blank" rel="noreferrer noopener">{name}</a>
      {v?.found === "yes" ? null : <span className="text-muted-foreground"> ({route.vetted ? "not confirmed" : "not checked yet"})</span>}
    </>
  );
}

export function RouteCard(p: {
  route: SavedRoute;
  costs: ReturnType<typeof routeCosts>;
  brief: PlanBrief;
  today: string;
  perks: CardPerks;
  cards: Map<string, EarnAdvice>;
  canPrice: boolean;
  pricing: boolean;
  choosable: boolean;
  busy: boolean;
  actions: React.ReactNode;
  hidden: React.ReactNode;
  adjust: Action;
  choose: Action;
}) {
  const { route: r, costs, brief } = p;
  const note = lengthNote(r, brief.when);
  const leave = leaveFor(r, brief, p.today);
  const prices = pricesFit(r) ? r.prices : null;
  const flight = prices?.flight ?? null;
  const missing = prices ? [flight && "error" in flight ? flight.error : null, ...prices.stays.map((s, i) => ("error" in s ? `${r.stops[i].place}: ${s.error}` : null))].filter((x) => x != null) : [];
  return (
    <Card className={r.mark === "keep" ? "border-primary" : ""}>
      <CardHeader>
        <CardTitle>{r.title}</CardTitle>
        <CardDescription>{r.summary}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <p>
          <strong className="text-base tabular-nums">About {formatMoney(costs.total)}</strong>
          <span className="text-muted-foreground"> {costs.checked + costs.seen > 0 ? `${formatMoney(costs.checked + costs.seen)} from real prices, ${formatMoney(costs.guessed)} guessed` : "all guessed so far"}</span>
          {brief.budget != null && costs.total > brief.budget ? <span className="text-warning"> · over your {formatMoney(brief.budget)}</span> : null}
          <br />
          <span className="text-muted-foreground">{routeNights(r)} nights · {routeTravelHours(r)} h travelling in all · {r.stops.length === 1 ? "one base" : `${r.stops.length} stops`}{note ? ` · ${note}` : ""}</span>
        </p>
        {p.pricing ? <p role="status">Checking fares and hotels…</p> : null}
        {prices ? (
          <p>
            {flight && "total" in flight ? <>Best leaving date found: <strong>{formatDay(prices.leave)}</strong> from {flight.from}.{flight.otherDates.length ? ` Other dates near that price: ${flight.otherDates.map((d) => formatDay(d.leave)).join("; ")}.` : ""}</> : <>Checked for leaving {formatDay(prices.leave)}.</>}
          </p>
        ) : r.whyThen && r.suggestedLeave ? <p>Suggested: leave {formatDay(r.suggestedLeave)}. {r.whyThen}</p> : null}
        <details>
          <summary className="cursor-pointer font-medium">What it costs, line by line</summary>
          <ul className="mt-2 divide-y">
            {costs.lines.map((l) => {
              const a = p.cards.get(`${r.id}:${l.ref}`);
              return (
                <li key={l.ref} className="space-y-0.5 py-2">
                  <div className="flex items-baseline justify-between gap-2"><span>{l.label}</span><span className="tabular-nums">{formatMoney(l.amount)}</span></div>
                  <div className="text-muted-foreground"><Badge variant={l.basis === "guess" ? "warning" : l.basis === "seen" ? "outline" : "secondary"}>{BASIS[l.basis]}</Badge> {l.note} {l.url ? <a className="underline" href={l.url} target="_blank" rel="noreferrer noopener">Open</a> : null}</div>
                  {a?.points ? <div>Pay with {a.points.card}: about {a.points.points.toLocaleString("en-US")} points{a.instead ? `. ${a.instead.card} ${a.instead.why === "bonus" ? "would help finish its sign-up bonus" : "gives more back in cash"}` : ""}</div> : a?.instead ? <div>Pay with {a.instead.card}</div> : null}
                </li>
              );
            })}
          </ul>
          {missing.length ? <ul className="list-disc pl-5 text-muted-foreground">{missing.map((m) => <li key={m}>{m}</li>)}</ul> : null}
        </details>

        {r.gettingThere ? <p>{r.gettingThere}</p> : null}
        <ol className="space-y-4">
          {r.stops.map((s, n) => (
            <li key={n} className="space-y-1">
              <div className="text-muted-foreground">{ITINERARY_ICONS[r.legs[n].mode]} {r.legs[n].title}, about {r.legs[n].hours} h</div>
              <div><strong><Place name={s.place} near={s.country} route={r} /></strong>, {s.nights} {s.nights === 1 ? "night" : "nights"}</div>
              <div className="flex flex-wrap gap-1">
                {s.vibe ? <Badge variant="outline">{s.vibe}</Badge> : null}
                {s.fit.why ? <Badge variant={fitVariant(s.fit.level)}>{FIT_LABELS[s.fit.level]}</Badge> : null}
                {s.vibe ? <Badge variant="outline">{WALKING_LABELS[s.walking]}</Badge> : null}
              </div>
              <div>{s.why} {s.fit.why}</div>
              {s.sights.length ? <ul className="list-disc pl-5">{s.sights.map((x) => <li key={x.name}><Place name={x.name} near={`${s.place}, ${s.country}`} route={r} />: {x.what}</li>)}</ul> : null}
              <div className="text-muted-foreground">Stay: {s.stayIdea}</div>
              {s.glutenFree ? <div className="text-muted-foreground">Gluten-free: {s.glutenFree}</div> : null}
            </li>
          ))}
          <li className="text-muted-foreground">{ITINERARY_ICONS[r.legs.at(-1)!.mode]} {r.legs.at(-1)!.title}, about {r.legs.at(-1)!.hours} h</li>
        </ol>
        {r.keyPoints.length ? (
          <div className="space-y-1">
            <h3 className="font-medium">Key points</h3>
            <ul className="space-y-1">
              {r.keyPoints.map((k, n) => <li key={n}><Place name={k.title} near={r.stops[0].country} route={r} /> <Badge variant="outline">{FIRMNESS_LABELS[k.firmness]}</Badge></li>)}
            </ul>
          </div>
        ) : null}
        <PointsUses uses={r.points} perks={p.perks} />
        <p><strong>The trade-off:</strong> {r.tradeOff}</p>
        {p.actions}

        {p.choosable ? (
          <>
            <details>
              <summary className="cursor-pointer font-medium">{prices ? "Change nights or date" : "Change nights or date, or check prices"}</summary>
              <form action={p.adjust} className="mt-2 space-y-3">
                {p.hidden}
                <input type="hidden" name="route" value={r.id} />
                <div className="flex flex-wrap items-end gap-2">
                  {r.stops.map((s, n) => <Field key={n} label={`Nights in ${s.place}`}><input name="nights" type="number" min="1" max="30" required defaultValue={s.nights} className={`${inputCls} w-20`} /></Field>)}
                  <Field label="Leave on (empty: find the best date)"><input name="leave" type="date" min={p.today} defaultValue={r.leave ?? ""} className={inputCls} /></Field>
                </div>
                {p.canPrice ? <input type="hidden" name="check" value="yes" /> : null}
                <SubmitButton pending="Saving…" className={buttonVariants({ size: "sm", variant: "outline" })}>{p.canPrice ? "Save and check prices" : "Save"}</SubmitButton>
                {p.canPrice ? <p className="text-xs text-muted-foreground">Uses about {r.stops.length + 6} of your free searches.</p> : <p className="text-xs text-muted-foreground">Add a free SerpApi key in Settings, under Connections, to check real fares and hotel prices.</p>}
              </form>
            </details>
            <form action={p.choose} className="flex flex-wrap items-end gap-2 border-t pt-3">
              {p.hidden}
              <input type="hidden" name="route" value={r.id} />
              <Field label="Leave on"><input name="startDate" type="date" required min={p.today} key={leave} defaultValue={leave} className={inputCls} /></Field>
              <SubmitButton pending="Creating…" className={buttonVariants({ size: "sm" })}>Make this our trip</SubmitButton>
            </form>
          </>
        ) : p.busy ? <p className="text-xs text-muted-foreground">You can choose once Claude has finished.</p> : null}
      </CardContent>
    </Card>
  );
}
