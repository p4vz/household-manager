import Link from "next/link";
import { notFound } from "next/navigation";
import { SubmitButton } from "@/components/submit-button";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { householdTimeZone, zonedParts } from "@/core/time/zoned";
import { DEAL_TEXT, getTrip, partyFor, pricesReady, tripDealStage, tripPrices } from "@/modules/trips/api";
import { ErrorBanner, Field, inputCls } from "@/modules/trips/ui/form";
import { formatDay } from "@/modules/trips/ui/format";
import { addPriceWatchAction, checkPriceAction, setTripWatchingAction, deletePriceWatchAction, setPriceTargetAction } from "../../actions";

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;

const STAGES = [
  { id: "flights", label: "Flights", now: "Hotels wait until your flights are booked." },
  { id: "stays", label: "Hotels", now: "Your flights are booked, so the app is looking for places to stay. Pick one on the Book tab." },
  { id: "ground", label: "Car, trains and ferries", now: "Flights and hotels are booked. What is left is getting around." },
];
/** The dates a watch is for. */
const dates = (q: Awaited<ReturnType<typeof tripPrices>>["watches"][number]["query"]) => {
  if (q.kind === "flight") return `${formatDay(q.depart)}${q.return ? ` to ${formatDay(q.return)}` : ", one way"}`;
  if (q.kind === "car") return `${formatDay(q.pickUp)} to ${formatDay(q.dropOff)}`;
  if (q.kind === "rail") return formatDay(q.on);
  return `${formatDay(q.checkIn)} to ${formatDay(q.checkOut)}${q.kind === "hotel" && q.freeCancellation ? ", free cancellation" : ""}`;
};
const SITE = { flight: "Google Flights", hotel: "Google", stay: "its page", car: "Skyscanner", rail: "Omio" };

export default async function TripPricesPage({ params, searchParams }: PageProps<"/trips/[slug]/prices">) {
  const { slug } = await params;
  const { error } = await searchParams;
  const trip = await getTrip(slug);
  if (!trip) notFound();
  const today = zonedParts(new Date(), householdTimeZone()).date;
  const [{ watches, every }, ready, party, stage] = await Promise.all([tripPrices(trip.id, today), pricesReady(), partyFor(trip.startDate), tripDealStage(trip.id)]);
  const step = STAGES.findIndex((s) => s.id === stage);
  const back = `/trips/${slug}/prices`;
  const hidden = (id: string) => (<><input type="hidden" name="id" value={id} /><input type="hidden" name="back" value={back} /></>);
  const who = (
    <>
      <Field label="Adults"><input name="adults" type="number" min={1} max={9} defaultValue={party.adults} className={`${inputCls} w-16`} /></Field>
      <Field label="Children's ages"><input name="childAges" defaultValue={party.childAges.join(", ")} pattern="[0-9,\s]*" className={`${inputCls} w-24`} /></Field>
      <Field label="Tell me at or below"><input name="target" inputMode="numeric" pattern="[0-9,$\s]*" placeholder="optional" className={`${inputCls} w-32`} /></Field>
    </>
  );

  return (
    <div className="space-y-6">
      <ErrorBanner error={error} />
      {ready ? null : (
        <p className="rounded-md border px-3 py-2 text-sm">
          Watching prices needs a free SerpApi key. <Link className="underline" href="/settings#trip-prices">Add it in Settings</Link>.
        </p>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Looking for deals</CardTitle>
          <CardDescription>
            {!trip.watchDeals ? "Paused. The app only checks what you add yourself." : stage === "done" ? "Nothing left to look for: everything is booked." : STAGES[step].now}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <ol className="flex flex-wrap gap-2">
            {STAGES.map((s, i) => {
              const now = i === step;
              return <li key={s.id} aria-current={now ? "step" : undefined} className={`rounded-full border px-3 py-1 ${now ? "border-primary bg-primary/10 font-medium" : "text-muted-foreground"}`}>{i + 1}. {s.label}{stage === "done" || i < step ? ", done" : ""}</li>;
            })}
          </ol>
          {trip.watchDeals && stage === "flights" && !trip.planning?.fly && !watches.some((w) => w.query.kind === "flight") ? <p>The app doesn&apos;t know the airports for this trip. Add the flight below and it takes over from there.</p> : null}
          <form action={setTripWatchingAction}><input type="hidden" name="tripId" value={trip.id} /><input type="hidden" name="back" value={back} /><input type="hidden" name="on" value={trip.watchDeals ? "no" : "yes"} /><Button size="sm" variant="ghost">{trip.watchDeals ? "Pause" : "Let the app look for deals"}</Button></form>
        </CardContent>
      </Card>
      {watches.length ? (
        <p className="text-sm text-muted-foreground">
          {every === 1 ? "Checked every day." : `Checked every ${every} days, to stay within the free searches.`} You both get a phone notification when a price drops. Turn it on under <Link className="underline" href="/settings#notifications">Phone</Link>.
        </p>
      ) : null}

      {watches.map((w) => (
        <Card key={w.id}>
          <CardHeader>
            <CardTitle>{w.title}</CardTitle>
            <CardDescription>
              {dates(w.query)}
              {`, ${w.query.adults + w.query.childAges.length} people`}
              {w.past ? ". No longer checked." : w.auto ? ". Added by the app." : ""}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {w.latest ? (
              <div>
                <p className="text-2xl font-semibold tabular-nums">{usd(w.latest.price)}</p>
                {w.deal ? <p className="font-medium text-green-700">Good price: {DEAL_TEXT[w.deal]}.</p> : null}
                <p>{w.latest.detail}. Seen {formatDay(w.latest.checkedOn)}.</p>
                <p className="text-muted-foreground">
                  {w.latest.typicalLow != null && w.latest.typicalHigh != null ? `Usually ${usd(w.latest.typicalLow)} to ${usd(w.latest.typicalHigh)}. ` : ""}
                  {w.lowest && w.checks > 1 ? `Lowest so far ${usd(w.lowest.price)} on ${formatDay(w.lowest.checkedOn)}.` : ""}
                </p>
              </div>
            ) : null}
            {w.lastError ? <p className="text-destructive">Last check: {w.lastError}</p> : null}
            {w.url ? <p><a className="underline" href={w.url} target="_blank" rel="noreferrer noopener">See it on {SITE[w.query.kind]}</a></p> : null}
            <div className="flex flex-wrap items-end gap-3">
              <form action={setPriceTargetAction} className="flex items-end gap-2">
                {hidden(w.id)}
                <Field label="Tell me at or below"><input name="target" inputMode="numeric" pattern="[0-9,$\s]*" defaultValue={w.target ?? ""} placeholder="any good drop" className={`${inputCls} w-32`} /></Field>
                <Button size="sm" variant="outline">Save</Button>
              </form>
              {w.past ? null : <form action={checkPriceAction}>{hidden(w.id)}<SubmitButton pending="Checking…" className={buttonVariants({ size: "sm", variant: "outline" })}>Check now</SubmitButton></form>}
              <form action={deletePriceWatchAction}>{hidden(w.id)}<Button size="sm" variant="ghost">Stop watching</Button></form>
            </div>
          </CardContent>
        </Card>
      ))}

      <Card>
        <CardHeader><CardTitle>Watch a flight</CardTitle></CardHeader>
        <CardContent>
          <form action={addPriceWatchAction} className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="tripId" value={trip.id} /><input type="hidden" name="back" value={back} /><input type="hidden" name="kind" value="flight" />
            <Field label="From"><input name="from" required defaultValue="PHL, EWR, JFK" className={`${inputCls} w-36`} /></Field>
            <Field label="To"><input name="to" required placeholder="ZRH, GVA" className={`${inputCls} w-28`} /></Field>
            <Field label="Leave"><input name="depart" type="date" required defaultValue={trip.startDate} className={inputCls} /></Field>
            <Field label="Return (empty for one way)"><input name="return" type="date" defaultValue={trip.endDate} className={inputCls} /></Field>
            <Field label="Stops">
              <select name="maxStops" defaultValue="1" className={inputCls}><option value="0">Nonstop</option><option value="1">Up to 1</option><option value="2">Up to 2</option><option value="">Any</option></select>
            </Field>
            {who}
            <SubmitButton pending="Looking it up…" className={buttonVariants({ size: "sm" })}>Watch</SubmitButton>
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Watch a hotel</CardTitle>
          <CardDescription>The price is for the whole stay. If you already booked a refundable rate, enter a bit less than you paid and you can rebook when it drops.</CardDescription>
        </CardHeader>
        <CardContent>
          <form action={addPriceWatchAction} className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="tripId" value={trip.id} /><input type="hidden" name="back" value={back} /><input type="hidden" name="kind" value="hotel" />
            <Field label="Hotel and town"><input name="hotel" required minLength={3} maxLength={120} className={`${inputCls} w-56`} /></Field>
            <Field label="Check in"><input name="checkIn" type="date" required defaultValue={trip.startDate} className={inputCls} /></Field>
            <Field label="Check out"><input name="checkOut" type="date" required defaultValue={trip.endDate} className={inputCls} /></Field>
            {who}
            <label className="flex h-8 items-center gap-2 text-sm"><input type="checkbox" name="freeCancellation" defaultChecked /> Free cancellation only</label>
            <SubmitButton pending="Looking it up…" className={buttonVariants({ size: "sm" })}>Watch</SubmitButton>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
