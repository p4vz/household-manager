import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { SubmitButton } from "@/components/submit-button";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatMoney } from "@/lib/utils";
import { getPlanRequest, isStale, latestStart, routeTravelHours } from "@/modules/trips/api";
import { ErrorBanner, Field, inputCls } from "@/modules/trips/ui/form";
import { FIRMNESS_LABELS, ITINERARY_ICONS, PACE_LABELS, formatDateRange } from "@/modules/trips/ui/format";
import { RefreshWhileWorking } from "@/modules/trips/ui/refresh-while-working";
import { chooseRouteAction, deletePlanAction, retryPlanAction } from "../../actions";

export default async function ComparePage({ params, searchParams }: PageProps<"/trips/plan/[id]">) {
  const { id } = await params;
  const { error } = await searchParams;
  const request = z.uuid().safeParse(id).success ? await getPlanRequest(id) : null;
  if (!request) notFound();
  const { brief, routes, sources } = request;
  const back = `/trips/plan/${id}`;
  const stuck = request.status === "working" && isStale(request.startedAt);
  const working = request.status === "working" && !stuck;

  return (
    <section className="max-w-6xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Compare routes</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">{brief.idea}</p>
        <p className="text-sm text-muted-foreground">
          {brief.nights} nights, between {formatDateRange(brief.earliest, brief.latest)} · {brief.party.travelers.join("; ")} · {PACE_LABELS[brief.pace]} pace
        </p>
      </div>
      <ErrorBanner error={error} />

      {working ? (
        <>
          <RefreshWhileWorking />
          <p role="status" className="text-sm">Claude is checking seasons, flights and travel times, then building routes. This usually takes a few minutes. You can leave this page and come back.</p>
        </>
      ) : null}
      {(request.error && !working) || stuck ? <p role="alert" className="text-sm text-destructive">{stuck ? "This took too long and stopped." : request.error}</p> : null}
      {request.status === "used" ? <p className="text-sm">You already made a trip from this. It&apos;s on the <Link className="underline" href="/trips">Trips page</Link>.</p> : null}

      <div className="grid items-start gap-4 lg:grid-cols-3">
        {routes.map((r, i) => (
          <Card key={i}>
            <CardHeader>
              <CardTitle>{r.title}</CardTitle>
              <CardDescription>{r.summary}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              <p>
                <strong className="tabular-nums">{formatMoney(r.costLow)} to {formatMoney(r.costHigh)}</strong>
                <span className="text-muted-foreground"> estimated · {routeTravelHours(r)} h travelling · {r.stops.length === 1 ? "one base" : `${r.stops.length} stops`}</span>
              </p>
              <ol className="space-y-2">
                {r.stops.map((s, n) => (
                  <li key={n}>
                    <div className="text-muted-foreground">{ITINERARY_ICONS[r.legs[n].mode]} {r.legs[n].title}, about {r.legs[n].hours} h</div>
                    <div><strong>{s.place}</strong>, {s.nights} {s.nights === 1 ? "night" : "nights"}</div>
                    <div>{s.why}</div>
                    <div className="text-muted-foreground">{s.stayIdea}</div>
                    {s.glutenFree ? <div className="text-muted-foreground">Gluten-free: {s.glutenFree}</div> : null}
                  </li>
                ))}
                <li className="text-muted-foreground">{ITINERARY_ICONS[r.legs.at(-1)!.mode]} {r.legs.at(-1)!.title}, about {r.legs.at(-1)!.hours} h</li>
              </ol>
              {r.keyPoints.length ? (
                <div className="space-y-1">
                  <h2 className="font-medium">Key points</h2>
                  <ul className="space-y-1">
                    {r.keyPoints.map((k, n) => (
                      <li key={n} className="flex flex-wrap items-center gap-2">{k.title} <Badge variant="outline">{FIRMNESS_LABELS[k.firmness]}</Badge></li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <p><strong>The trade-off:</strong> {r.tradeOff}</p>
              {request.status === "ready" ? (
                <form action={chooseRouteAction} className="flex flex-wrap items-end gap-2 border-t pt-3">
                  <input type="hidden" name="id" value={id} />
                  <input type="hidden" name="route" value={i} />
                  <input type="hidden" name="back" value={back} />
                  <Field label="Leave on"><input name="startDate" type="date" required min={brief.earliest} max={latestStart(brief)} defaultValue={brief.earliest} className={inputCls} /></Field>
                  <SubmitButton pending="Creating…" className={buttonVariants({ size: "sm" })}>Choose this route</SubmitButton>
                </form>
              ) : null}
            </CardContent>
          </Card>
        ))}
      </div>

      {routes.length ? (
        <div className="space-y-1 text-xs text-muted-foreground">
          <p>Costs and times are estimates. {sources.length ? "Facts were checked on these pages:" : "Claude couldn't check facts online this time, so confirm seasons and flights before booking."}</p>
          {sources.length ? (
            <ul>
              {sources.map((s) => <li key={s.url}><a className="underline" href={s.url} target="_blank" rel="noreferrer noopener">{s.title ?? s.url}</a></li>)}
            </ul>
          ) : null}
        </div>
      ) : null}

      {request.status !== "used" && !working ? (
        <div className="flex gap-2">
          <form action={retryPlanAction}>
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="back" value={back} />
            <Button size="sm" variant="outline">{routes.length ? "Find different routes" : "Try again"}</Button>
          </form>
          <form action={deletePlanAction}>
            <input type="hidden" name="id" value={id} />
            <Button size="sm" variant="ghost">Delete</Button>
          </form>
        </div>
      ) : null}
    </section>
  );
}
