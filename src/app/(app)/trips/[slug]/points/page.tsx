import Link from "next/link";
import { notFound } from "next/navigation";
import { SubmitButton } from "@/components/submit-button";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { requireUserOrRedirect } from "@/core/auth/guard";
import { householdTimeZone, zonedParts } from "@/core/time/zoned";
import { formatMoney } from "@/lib/utils";
import { OWNER_LABELS, viewerFromLabel } from "@/modules/finance/api";
import { PROGRAMS, PROGRAM_IDS, TRANSFER_NOTES, defaultBookBy, getTrip, tripPoints } from "@/modules/trips/api";
import { ErrorBanner, Field, inputCls } from "@/modules/trips/ui/form";
import { formatDay } from "@/modules/trips/ui/format";
import { addPointsGoalAction, deletePointsGoalAction } from "../../actions";

const n = (x: number) => x.toLocaleString("en-US");

export default async function TripPointsPage({ params, searchParams }: PageProps<"/trips/[slug]/points">) {
  const { slug } = await params;
  const { error } = await searchParams;
  const [trip, user] = await Promise.all([getTrip(slug), requireUserOrRedirect()]);
  if (!trip) notFound();
  const today = zonedParts(new Date(), householdTimeZone()).date;
  const { goals, balances } = await tripPoints(viewerFromLabel(user.owner), trip.id, today);
  const back = `/trips/${slug}/points`;

  return (
    <div className="space-y-6">
      <ErrorBanner error={error} />
      {balances.length === 0 ? (
        <p className="text-sm">Enter your balances on <Link className="underline" href="/trips/points">Points</Link> first, so the gaps below are real.</p>
      ) : null}

      {goals.map((g) => {
        const { progress: p } = g;
        const program = PROGRAMS[g.program];
        const transfers = p.parts.some((x) => x.program !== g.program);
        return (
          <Card key={g.id}>
            <CardHeader>
              <CardTitle>{n(g.needed)} {program.label}{g.label ? ` for ${g.label}` : ""}</CardTitle>
              <CardDescription>To book by {formatDay(g.bookBy)}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              <div className="space-y-1">
                <div className="relative">
                  <Progress value={Math.min(100, ((p.have + p.earning) / g.needed) * 100)} indicatorClassName="bg-primary/40" />
                  <Progress value={Math.min(100, (p.have / g.needed) * 100)} className="absolute inset-0 bg-transparent" />
                </div>
                <p>
                  <strong>{p.have >= g.needed ? "You have enough now." : p.short === 0 ? "On track with your usual spending." : `About ${n(p.short)} short by then.`}</strong>{" "}
                  You have {n(p.have)}{p.earning > 0 ? `, and would earn about ${n(p.earning)} more` : ""}.
                </p>
              </div>

              {p.parts.length ? (
                <ul className="text-muted-foreground">
                  {p.parts.map((x) => <li key={x.program + x.holder}>{OWNER_LABELS[x.holder]}: {n(x.balance)} {PROGRAMS[x.program].label}</li>)}
                </ul>
              ) : null}
              {p.parts.some((x) => x.holder !== p.parts[0].holder) ? <p className="text-muted-foreground">Each of you can book seats from your own balance. Check the program&apos;s rules before moving points between you.</p> : null}

              {p.have < g.needed ? (
                <div className="space-y-1">
                  <h2 className="font-medium">How to earn the rest</h2>
                  <ul className="list-disc space-y-1 pl-5">
                    {p.bonuses.map((b) => <li key={b.card}>Finish the <strong>{b.card}</strong> welcome bonus: spend {formatMoney(b.remaining)} more by {formatDay(b.deadline)} for {n(b.points)} points.</li>)}
                    {p.earners.map((e) => <li key={e.card}><strong>{e.card}</strong> earns about {n(e.perMonth)} a month at your usual spending.</li>)}
                    <li>See <Link className="underline" href={`/trips/${slug}/cards`}>Which card</Link> for the best card for each booking on this trip.</li>
                    {p.offers.map((o) => (
                      <li key={o.card}>
                        A new <strong>{o.card}</strong> offers {n(o.points)} points for {formatMoney(o.minSpend)} in {o.windowMonths} months, which your normal spending covers. Annual fee {formatMoney(o.annualFee)}.
                        <span className="text-muted-foreground"> {o.verifiedAt ? `Checked ${formatDay(o.verifiedAt)}.` : "Not checked with the issuer yet."} Confirm the offer and that you qualify.</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {program.url ? (
                <div>
                  <h2 className="font-medium">Check {program.kind === "hotel" ? "nights" : "seats"} for free</h2>
                  <p><a className="underline" href={program.url} target="_blank" rel="noreferrer noopener">{new URL(program.url).hostname.replace("www.", "")}</a>. {program.how} {program.kind === "airline" ? "If four seats don't show, try two and two." : ""}</p>
                </div>
              ) : null}
              {transfers ? <p className="text-muted-foreground">Some of this is bank points. Transfer them only after you see the seats or nights, because a transfer can&apos;t be undone. {TRANSFER_NOTES[g.program] ?? ""}</p> : null}

              <form action={deletePointsGoalAction}>
                <input type="hidden" name="id" value={g.id} />
                <input type="hidden" name="back" value={back} />
                <Button size="sm" variant="ghost">Remove target</Button>
              </form>
            </CardContent>
          </Card>
        );
      })}

      <Card>
        <CardHeader>
          <CardTitle>Add a points target</CardTitle>
          <CardDescription>Look up what the seats or nights cost in points, then enter the total for everyone.</CardDescription>
        </CardHeader>
        <CardContent>
          <form action={addPointsGoalAction} className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="tripId" value={trip.id} />
            <input type="hidden" name="back" value={back} />
            <Field label="Program">
              <select name="program" className={inputCls}>{PROGRAM_IDS.filter((p) => PROGRAMS[p].kind !== "bank").map((p) => <option key={p} value={p}>{PROGRAMS[p].label}</option>)}</select>
            </Field>
            <Field label="Points for everyone"><input name="needed" required inputMode="numeric" pattern="[0-9,\s]*" className={`${inputCls} w-32`} placeholder="240,000" /></Field>
            <Field label="What for"><input name="label" maxLength={120} className={`${inputCls} w-48`} placeholder="four round trips" /></Field>
            <Field label="Book by"><input name="bookBy" type="date" required max={trip.startDate} defaultValue={defaultBookBy(trip.startDate, today)} className={inputCls} /></Field>
            <SubmitButton pending="Adding…" className={buttonVariants({ size: "sm" })}>Add</SubmitButton>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
