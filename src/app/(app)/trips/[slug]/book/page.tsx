import Link from "next/link";
import { notFound } from "next/navigation";
import { SubmitButton } from "@/components/submit-button";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireUserOrRedirect } from "@/core/auth/guard";
import { householdTimeZone, zonedParts } from "@/core/time/zoned";
import { formatMoney } from "@/lib/utils";
import { viewerFromLabel } from "@/modules/finance/api";
import { bookingLinks, partyFor, pricesReady, stayOptions, tripCardPlan, tripPlan } from "@/modules/trips/api";
import { BookingForm } from "@/modules/trips/ui/booking-form";
import { ErrorBanner } from "@/modules/trips/ui/form";
import { ITINERARY_ICONS, formatDay, localDay } from "@/modules/trips/ui/format";
import { NextDecision } from "@/modules/trips/ui/next-decision";
import { addBackupAction, findStaysAction, markBookedAction, pickStayAction, markCancelledAction, useBackupAction as backupAction } from "../../actions";

type Step = NonNullable<Awaited<ReturnType<typeof tripPlan>>>["steps"][number];

export default async function BookPage({ params, searchParams }: PageProps<"/trips/[slug]/book">) {
  const { slug } = await params;
  const { error } = await searchParams;
  const today = zonedParts(new Date(), householdTimeZone()).date;
  const [plan, user] = await Promise.all([tripPlan(slug, today), requireUserOrRedirect()]);
  if (!plan) notFound();
  const { trip, steps, backups, order, decision } = plan;
  const [cardPlan, party, found, canPrice] = await Promise.all([tripCardPlan(viewerFromLabel(user.owner), trip.id), partyFor(trip.startDate), stayOptions(trip.id), pricesReady()]);
  const back = `/trips/${slug}/book`;
  const place = new Map(trip.destinations.map((d) => [d.id, d.name]));
  const card = new Map(cardPlan.steps.map((s) => [s.id, s.plan]));
  const from = (s: Step) => localDay(s.startsAt, s.timezone);
  const to = (s: Step) => (s.endsAt ? localDay(s.endsAt, s.endTimezone ?? s.timezone) : null);
  const flights = steps.filter((s) => s.kind === "flight");
  const returnOn = (s: Step) => (flights.length === 2 && s.id === flights[0].id ? from(flights[1]) : null);
  const open = [...order.now, ...order.later, ...order.canWait];
  const done = steps.filter((s) => s.bookingStatus === "booked" || s.bookingStatus === "confirmed");
  const dates = (s: Step) => `${formatDay(from(s))}${s.kind === "lodging" && to(s) ? ` to ${formatDay(to(s)!)}` : ""}`;
  const one = (id: string, action: (f: FormData) => Promise<void>, label: string) => (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="back" value={back} />
      <Button size="sm" variant="ghost">{label}</Button>
    </form>
  );

  return (
    <div className="space-y-6">
      <ErrorBanner error={error} />
      <p className="text-sm text-muted-foreground">
        You book and pay on each supplier&apos;s own site. Check the dates, the names and the cancellation terms there before you pay, then record it here.
      </p>

      <NextDecision decision={decision} slug={slug} />
      <h2 className="font-semibold">To book, in order</h2>
      {open.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing is waiting to be booked. Mark a step &quot;Needs booking&quot; on the <Link className="underline" href={`/trips/${slug}/itinerary`}>Itinerary</Link> tab to see it here.</p>
      ) : null}
      {open.map((s) => {
        const best = card.get(s.id);
        const stays = found.get(s.id);
        const notYet = s.bookingOpensOn != null && s.bookingOpensOn > today;
        return (
          <Card key={s.id} id={`book-${s.id}`} className={s.id === decision.next?.id ? "scroll-mt-20 border-primary" : "scroll-mt-20"}>
            <CardHeader>
              <CardTitle>{ITINERARY_ICONS[s.kind]} {s.title}</CardTitle>
              <CardDescription>{dates(s)}{s.cost != null ? `, about ${formatMoney(s.cost)}` : ""}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {notYet ? <p>Booking opens {formatDay(s.bookingOpensOn!)}. You&apos;ll get a phone reminder that day.</p> : null}
              {best ? <p>Pay with <strong>{best.recommended.card}</strong>{best.reason === "bonus" ? ", which helps finish its sign-up bonus" : ""}.</p> : null}
              {s.kind === "lodging" ? <p className="text-muted-foreground">Choose a free cancellation rate if the difference is small, so you can change your mind or rebook when the price drops.</p> : null}
              {stays?.options.length ? (
                <div className="space-y-2">
                  <h3 className="font-medium">Pick one of these</h3>
                  <ul className="divide-y rounded-md border">
                    {stays.options.map((o) => (
                      <li key={o.name} className="flex flex-wrap items-center justify-between gap-2 p-3">
                        <div>
                          <a className="font-medium underline" href={o.url} target="_blank" rel="noreferrer noopener">{o.name}</a>
                          <div className="text-muted-foreground">{[o.rating != null && `${o.rating} of 5${o.reviews ? ` from ${o.reviews.toLocaleString("en-US")} reviews` : ""}`, o.stars].filter(Boolean).join(", ")}</div>
                          <div className="tabular-nums">{formatMoney(o.total)} for the stay{o.taxesIn ? "" : ", before some taxes"}</div>
                        </div>
                        {o.name === s.title ? <Badge>Your pick</Badge> : (
                          <form action={pickStayAction}>
                            <input type="hidden" name="id" value={s.id} />
                            <input type="hidden" name="name" value={o.name} />
                            <input type="hidden" name="back" value={back} />
                            <Button size="sm" variant="outline">Choose</Button>
                          </form>
                        )}
                      </li>
                    ))}
                  </ul>
                  <p className="text-muted-foreground">Rated 4 or higher. Prices from Google Hotels, {formatDay(stays.checkedOn)}. Check on their site that one room takes all of you.</p>
                </div>
              ) : null}
              {stays?.error ? <p className="text-muted-foreground">{stays.error}</p> : null}
              {s.kind === "lodging" && canPrice ? (
                <form action={findStaysAction}>
                  <input type="hidden" name="id" value={s.id} />
                  <input type="hidden" name="back" value={back} />
                  <SubmitButton pending="Looking…" className={buttonVariants({ size: "sm", variant: stays ? "ghost" : "default" })}>{stays ? "Look again" : "Show me up to five places with prices"}</SubmitButton>
                </form>
              ) : null}
              <div className="flex flex-wrap gap-2">
                {bookingLinks(s, { from: from(s), to: to(s) }, place.get(s.destinationId ?? "") ?? null, party, returnOn(s)).map((l) => (
                  <a key={l.url} href={l.url} target="_blank" rel="noreferrer noopener" className={buttonVariants({ size: "sm", variant: "outline" })}>{l.label}</a>
                ))}
              </div>
              <details>
                <summary className="cursor-pointer font-medium">I booked it</summary>
                <BookingForm action={markBookedAction} id={s.id} back={back} submit="Save booking" start={{ provider: s.provider }} cards={cardPlan.cards} />
              </details>
            </CardContent>
          </Card>
        );
      })}

      {done.length ? <h2 className="font-semibold">Booked</h2> : null}
      {done.map((s) => (
        <Card key={s.id}>
          <CardHeader>
            <CardTitle>{ITINERARY_ICONS[s.kind]} {s.title}</CardTitle>
            <CardDescription>{[dates(s), s.provider, s.confirmation && `ref ${s.confirmation}`, s.cost != null && formatMoney(s.cost)].filter(Boolean).join(", ")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {s.freeCancelUntil ? <p>{s.freeCancelUntil >= today ? `Free to cancel until ${formatDay(s.freeCancelUntil)}.` : "Free cancellation has ended."}</p> : null}
            {backups.filter((b) => b.backupForId === s.id).map((b) => (
              <div key={b.id} className="rounded-md border p-3">
                <div className="flex flex-wrap items-center gap-2"><Badge variant="outline">Backup</Badge><strong>{b.title}</strong><span className="text-muted-foreground">{[b.provider, b.confirmation && `ref ${b.confirmation}`, b.cost != null && formatMoney(b.cost)].filter(Boolean).join(", ")}</span></div>
                <p>Free to cancel until {formatDay(b.freeCancelUntil!)}. Cancel it on their site by then if you don&apos;t need it.</p>
                <div className="flex flex-wrap gap-1">
                  {one(b.id, backupAction, "Use this instead")}
                  {one(b.id, markCancelledAction, "I cancelled it")}
                </div>
              </div>
            ))}
            <details>
              <summary className="cursor-pointer text-muted-foreground">Change details</summary>
              <BookingForm action={markBookedAction} id={s.id} back={back} submit="Save" start={s} cards={cardPlan.cards} />
              {one(s.id, markCancelledAction, "I cancelled it")}
            </details>
            <details>
              <summary className="cursor-pointer text-muted-foreground">Add a refundable backup</summary>
              <BookingForm action={addBackupAction} id={s.id} back={back} submit="Save backup" backup />
            </details>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
