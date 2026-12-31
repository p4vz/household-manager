import Link from "next/link";
import { notFound } from "next/navigation";
import { SubmitButton } from "@/components/submit-button";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { zonedParts, householdTimeZone } from "@/core/time/zoned";
import { formatMoney } from "@/lib/utils";
import { DAY_PARTS, FIRMNESS, isStale, tripPlan } from "@/modules/trips/api";
import { ErrorBanner, Field, inputCls } from "@/modules/trips/ui/form";
import {
  BOOKING_LABELS,
  FIRMNESS_LABELS,
  ITINERARY_ICONS,
  MOOD_LABELS,
  PART_LABELS,
  SUITS_LABELS,
  bookingVariant,
  formatDay,
  localDay,
} from "@/modules/trips/ui/format";
import { NextDecision } from "@/modules/trips/ui/next-decision";
import { RefreshWhileWorking } from "@/modules/trips/ui/refresh-while-working";
import {
  addOpenTimeAction,
  addOptionAction,
  deleteOpenTimeAction,
  deleteOptionAction,
  pickOptionAction,
  setGroupsAction,
  suggestIdeasAction,
  updateKeyPointAction,
} from "../../actions";

type Plan = NonNullable<Awaited<ReturnType<typeof tripPlan>>>;
const small = buttonVariants({ size: "sm", variant: "outline" });

export default async function PlanTab({ params, searchParams }: PageProps<"/trips/[slug]/plan">) {
  const { slug } = await params;
  const { error } = await searchParams;
  const plan = await tripPlan(slug, zonedParts(new Date(), householdTimeZone()).date);
  if (!plan) notFound();
  const { trip, steps, slots, travelers, issues, order, decision } = plan;
  const back = `/trips/${slug}/plan`;
  const working = slots.some((s) => s.ideasStatus === "working" && !isStale(s.ideasStartedAt));
  const missing = slots.some((s) => s.ideasStatus !== "ready" && s.options.length === 0);
  const placeName = new Map(trip.destinations.map((d) => [d.id, d.name]));
  const toReserve = slots.flatMap((s) => s.options.filter((o) => o.pickedFor && o.bookAhead).map((o) => ({ ...o, onDate: s.onDate })));
  const hasOrder = toReserve.length > 0 || order.now.length + order.later.length + order.canWait.length + order.cancelBy.length > 0;

  return (
    <div className="space-y-6">
      {working ? <RefreshWhileWorking /> : null}
      <ErrorBanner error={error} />

      <NextDecision decision={decision} slug={slug} />
      {issues.length ? (
        <Card className="border-warning">
          <CardHeader><CardTitle>Doesn&apos;t fit yet</CardTitle></CardHeader>
          <CardContent><ul className="list-disc space-y-1 pl-5 text-sm">{issues.map((x) => <li key={x}>{x}</li>)}</ul></CardContent>
        </Card>
      ) : null}

      {hasOrder ? (
        <Card>
          <CardHeader>
            <CardTitle>What to book, in order</CardTitle>
            <CardDescription>Flights first, because the stays depend on their dates. <Link className="underline" href={`/trips/${slug}/book`}>Start booking</Link></CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <OrderList title="Now" steps={order.now} slug={slug} />
            <OrderList title="When sales open" steps={order.later} slug={slug} date="bookingOpensOn" />
            {toReserve.length ? (
              <div>
                <h3 className="font-medium">Options you picked that need a reservation</h3>
                <ul className="list-disc space-y-1 pl-5">{toReserve.map((o) => <li key={o.id}>{o.title}<span className="text-muted-foreground"> · {formatDay(o.onDate)}</span></li>)}</ul>
              </div>
            ) : null}
            <OrderList title="Can wait" steps={order.canWait} slug={slug} />
            <OrderList title="Last day to cancel free" steps={order.cancelBy} slug={slug} date="freeCancelUntil" />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Key points</CardTitle>
          <CardDescription>Fixed ones hold the trip together. Move one and anything it breaks shows up at the top.</CardDescription>
        </CardHeader>
        <CardContent>
          {steps.length === 0 ? <p className="text-sm text-muted-foreground">No steps yet. Add flights and stays on the <Link className="underline" href={`/trips/${slug}/itinerary`}>Itinerary</Link> tab.</p> : null}
          <ul className="divide-y">
            {steps.map((s) => (
              <li key={s.id} className="space-y-2 py-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span>{ITINERARY_ICONS[s.kind]}</span>
                  <span className="text-muted-foreground">
                    {formatDay(localDay(s.startsAt, s.timezone))}
                    {s.kind === "lodging" && s.endsAt ? ` to ${formatDay(localDay(s.endsAt, s.endTimezone ?? s.timezone))}` : ""}
                  </span>
                  <Link className="font-medium hover:underline" href={`/trips/${slug}/itinerary#step-${s.id}`}>{s.title}</Link>
                  <Badge variant={s.firmness === "fixed" ? "default" : "outline"}>{FIRMNESS_LABELS[s.firmness]}</Badge>
                  <Badge variant={bookingVariant(s.bookingStatus)}>{BOOKING_LABELS[s.bookingStatus]}</Badge>
                  {s.cost != null ? <span className="tabular-nums text-muted-foreground">{formatMoney(s.cost)}</span> : null}
                </div>
                <details>
                  <summary className="cursor-pointer text-muted-foreground">Change</summary>
                  <form action={updateKeyPointAction} className="mt-2 flex flex-wrap items-end gap-2">
                    <input type="hidden" name="id" value={s.id} />
                    <input type="hidden" name="back" value={back} />
                    <Field label="How firm">
                      <select name="firmness" defaultValue={s.firmness} className={inputCls}>
                        {FIRMNESS.map((x) => <option key={x} value={x}>{FIRMNESS_LABELS[x]}</option>)}
                      </select>
                    </Field>
                    <Field label="Move by days (-1 is earlier)"><input name="moveDays" type="number" min="-60" max="60" defaultValue={0} className={`${inputCls} w-24`} /></Field>
                    <Field label="Free to cancel until"><input name="freeCancelUntil" type="date" defaultValue={s.freeCancelUntil ?? ""} className={inputCls} /></Field>
                    <SubmitButton pending="Saving…" className={small}>Save</SubmitButton>
                  </form>
                </details>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold">Open time</h2>
            <p className="text-sm text-muted-foreground">Pick an option on the day, or leave it open.</p>
          </div>
          {missing && !working ? (
            <form action={suggestIdeasAction}>
              <input type="hidden" name="tripId" value={trip.id} />
              <input type="hidden" name="back" value={back} />
              <SubmitButton pending="Asking…" className={small}>Fill in ideas</SubmitButton>
            </form>
          ) : null}
        </div>
        {working ? <p role="status" className="text-sm text-muted-foreground">Claude is finding options. They appear here place by place.</p> : null}
        {slots.map((slot) => (
          <Slot key={slot.id} slot={slot} place={placeName.get(slot.destinationId ?? "") ?? null} travelers={travelers} tripId={trip.id} back={back} />
        ))}
        <form action={addOpenTimeAction} className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="tripId" value={trip.id} />
          <input type="hidden" name="back" value={back} />
          <Field label="Keep more time open"><input name="onDate" type="date" required min={trip.startDate} max={trip.endDate} defaultValue={trip.startDate} className={inputCls} /></Field>
          <Field label="Part of the day">
            <select name="part" className={inputCls}>{DAY_PARTS.map((p) => <option key={p} value={p}>{PART_LABELS[p]}</option>)}</select>
          </Field>
          <Button size="sm" variant="outline">Add</Button>
        </form>
      </div>
    </div>
  );
}

function OrderList({ title, steps, slug, date }: { title: string; steps: Plan["steps"]; slug: string; date?: "bookingOpensOn" | "freeCancelUntil" }) {
  if (!steps.length) return null;
  return (
    <div>
      <h3 className="font-medium">{title}</h3>
      <ol className="list-decimal space-y-1 pl-5">
        {steps.map((s) => (
          <li key={s.id}>
            <Link className="hover:underline" href={`/trips/${slug}/itinerary#step-${s.id}`}>{s.title}</Link>
            {date && s[date] ? <span className="text-muted-foreground"> · {formatDay(s[date])}</span> : null}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Slot({ slot, place, travelers, tripId, back }: { slot: Plan["slots"][number]; place: string | null; travelers: Plan["travelers"]; tripId: string; back: string }) {
  const split = slot.options.some((o) => o.pickedFor === "one" || o.pickedFor === "two");
  const names = (inOne: boolean) => travelers.filter((t) => slot.groupOne.includes(t.id) === inOne).map((t) => t.name).join(", ");
  const picked = { all: "Picked", one: names(true) || "Group 1", two: names(false) || "Group 2" };
  const busy = slot.ideasStatus === "working" && !isStale(slot.ideasStartedAt);
  return (
    <Card className="gap-3 py-4">
      <CardHeader>
        <CardTitle className="text-base">{formatDay(slot.onDate)}, {PART_LABELS[slot.part].toLowerCase()}{place ? ` in ${place}` : ""}</CardTitle>
        {split && slot.meetUp ? <CardDescription>Meet up: {slot.meetUp}</CardDescription> : null}
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {slot.ideasStatus === "failed" && !slot.options.length ? <p className="text-muted-foreground">No ideas came back. Try again, or add your own.</p> : null}
        <ul className="flex snap-x gap-3 overflow-x-auto md:grid md:grid-cols-3 md:overflow-visible">
          {slot.options.map((o) => (
            <li key={o.id} className={`flex min-w-[78%] snap-start flex-col gap-2 rounded-md md:min-w-0 border p-3 ${o.pickedFor ? "border-primary bg-primary/5" : ""}`}>
              <div className="font-medium">{o.title}</div>
              <div className="flex flex-wrap gap-1">
                {o.pickedFor ? <Badge>{picked[o.pickedFor]}</Badge> : null}
                {o.mood ? <Badge variant="outline">{MOOD_LABELS[o.mood]}</Badge> : null}
                {o.suits !== "everyone" ? <Badge variant="outline">{SUITS_LABELS[o.suits]}</Badge> : null}
                {o.bookAhead ? <Badge variant="warning">Book ahead</Badge> : null}
              </div>
              {o.description ? <p>{o.description}</p> : null}
              <p className="text-muted-foreground">{[o.hours ? `about ${o.hours} h` : null, o.cost != null ? `about ${formatMoney(o.cost)}` : null].filter(Boolean).join(" · ")}</p>
              <div className="mt-auto flex flex-wrap gap-1">
                {o.pickedFor ? (
                  <Pick id={o.id} back={back} value="" label="Clear" />
                ) : (
                  <>
                    <Pick id={o.id} back={back} value="all" label="Everyone" />
                    <Pick id={o.id} back={back} value="one" label="Group 1" />
                    <Pick id={o.id} back={back} value="two" label="Group 2" />
                  </>
                )}
                <form action={deleteOptionAction}>
                  <input type="hidden" name="id" value={o.id} />
                  <input type="hidden" name="back" value={back} />
                  <Button size="sm" variant="ghost">Remove</Button>
                </form>
              </div>
            </li>
          ))}
        </ul>
        {split && travelers.length ? (
          <form action={setGroupsAction} className="flex flex-wrap items-end gap-3 rounded-md border p-3">
            <input type="hidden" name="slotId" value={slot.id} />
            <input type="hidden" name="back" value={back} />
            <fieldset>
              <legend className="mb-1 text-xs text-muted-foreground">Group 1 (everyone else is group 2)</legend>
              <div className="flex flex-wrap gap-3">
                {travelers.map((t) => (
                  <label key={t.id} className="flex items-center gap-2"><input type="checkbox" name="groupOne" value={t.id} defaultChecked={slot.groupOne.includes(t.id)} /> {t.name}</label>
                ))}
              </div>
            </fieldset>
            <Field label="Meet up where and when"><input name="meetUp" maxLength={200} defaultValue={slot.meetUp ?? ""} placeholder="Station café, 4 pm" className={`${inputCls} w-52`} /></Field>
            <SubmitButton pending="Saving…" className={small}>Save groups</SubmitButton>
          </form>
        ) : null}
        <details>
          <summary className="cursor-pointer text-muted-foreground">{busy ? "Finding options…" : "Add or change options"}</summary>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <form action={addOptionAction} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="slotId" value={slot.id} />
              <input type="hidden" name="back" value={back} />
              <Field label="Your own idea"><input name="title" required maxLength={200} className={`${inputCls} w-52`} /></Field>
              <Field label="Cost ($)"><input name="cost" type="number" min="0" step="1" className={`${inputCls} w-24`} /></Field>
              <Button size="sm" variant="outline">Add</Button>
            </form>
            {!busy ? (
              <form action={suggestIdeasAction}>
                <input type="hidden" name="tripId" value={tripId} />
                <input type="hidden" name="slotId" value={slot.id} />
                <input type="hidden" name="back" value={back} />
                <Button size="sm" variant="outline">More ideas</Button>
              </form>
            ) : null}
            <form action={deleteOpenTimeAction}>
              <input type="hidden" name="id" value={slot.id} />
              <input type="hidden" name="back" value={back} />
              <Button size="sm" variant="ghost">Remove this open time</Button>
            </form>
          </div>
        </details>
      </CardContent>
    </Card>
  );
}

function Pick({ id, back, value, label }: { id: string; back: string; value: string; label: string }) {
  return (
    <form action={pickOptionAction}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="back" value={back} />
      <input type="hidden" name="pickedFor" value={value} />
      <Button size="sm" variant="outline">{label}</Button>
    </form>
  );
}
