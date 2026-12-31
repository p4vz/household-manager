import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { SubmitButton } from "@/components/submit-button";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireUserOrRedirect } from "@/core/auth/guard";
import { householdTimeZone, zonedParts } from "@/core/time/zoned";
import { viewerFromLabel } from "@/modules/finance/api";
import { bestCards, cardPerks, describeWhen, getPlanRequest, isStale, listPlanMessages, planNextStep, pricesReady, routeCosts, isPricing, planFares, type PlanIdea } from "@/modules/trips/api";
import { FareList } from "@/modules/trips/ui/fare-list";
import { FormFeedback } from "@/modules/trips/ui/feedback";
import { ErrorBanner, Field, textareaCls } from "@/modules/trips/ui/form";
import { IdeaCard } from "@/modules/trips/ui/idea-card";
import { DIAL_NAMES, PlanDials, dialValues } from "@/modules/trips/ui/plan-dials";
import { RouteCard } from "@/modules/trips/ui/route-card";
import { RefreshWhileWorking } from "@/modules/trips/ui/refresh-while-working";
import { adjustRouteAction, bookFareAction, changeDialsAction, feedbackAction, hideFareAction, lookForFaresAction, planAroundFareAction, watchFaresAction, chooseRouteAction, deletePlanAction, markOptionAction, nextRoundAction, sayInPlanAction, showStageAction } from "../../actions";

const WORKING = {
  ideas: "Claude is looking up places, flights and seasons, then picking ideas. This usually takes a few minutes. You can leave this page and come back.",
  routes: "Claude is building routes, then checking that every place exists and what it costs. Routes appear first and the checks follow.",
  chat: "Claude is answering.",
};
/** Typical costs, only to work out which card suits each kind of booking. */
const TYPICAL = [
  { ref: "flight", kind: "flight" as const, label: "Flights", amount: 3000 },
  { ref: "stay", kind: "lodging" as const, label: "Hotels", amount: 3000 },
  { ref: "activity", kind: "activity" as const, label: "Activities", amount: 500 },
];

export default async function NarrowDownPage({ params, searchParams }: PageProps<"/trips/plan/[id]">) {
  const { id } = await params;
  const { error } = await searchParams;
  const user = await requireUserOrRedirect();
  const request = z.uuid().safeParse(id).success ? await getPlanRequest(id) : null;
  if (!request) notFound();
  const { brief, ideas, routes, sources, stage, job } = request;
  const viewer = viewerFromLabel(user.owner);
  const today = zonedParts(new Date(), householdTimeZone()).date;
  const costs = new Map(routes.map((r) => [r.id, routeCosts(r)]));
  const [messages, perks, canPrice, fares, cards] = await Promise.all([
    listPlanMessages(id),
    cardPerks(),
    pricesReady(),
    planFares(request, today),
    bestCards(viewer, [...TYPICAL, ...(stage === "routes" ? routes.flatMap((r) => costs.get(r.id)!.lines.map((l) => ({ ...l, ref: `${r.id}:${l.ref}` }))) : [])], today),
  ]);
  const back = `/trips/plan/${id}`;
  const stuck = request.status === "working" && isStale(request.startedAt);
  const working = request.status === "working" && !stuck;
  const used = request.status === "used";
  const idle = !working && !used;
  const pricing = routes.some((r) => isPricing(r));
  const options = stage === "ideas" ? ideas : routes;
  const open = [...options].filter((o) => o.mark !== "drop").sort((a, b) => Number(b.mark === "keep") - Number(a.mark === "keep"));
  const dropped = options.filter((o) => o.mark === "drop");
  const kept = ideas.filter((i) => i.mark === "keep").length;
  const small = buttonVariants({ size: "sm", variant: "outline" });
  const hidden = <><input type="hidden" name="id" value={id} /><input type="hidden" name="back" value={back} /></>;
  const round = (kind: "again" | "ideas" | "routes", label: string, cls = small) => (
    <form action={nextRoundAction}>{hidden}<input type="hidden" name="kind" value={kind} /><SubmitButton pending="Starting…" className={cls}>{label}</SubmitButton></form>
  );
  const markButtons = (o: { id: string; mark: string | null }) =>
    used ? null : (
      <div className="flex gap-1">
        {(["keep", "drop"] as const).map((m) => (
          <form key={m} action={markOptionAction}>
            {hidden}
            <input type="hidden" name="option" value={o.id} />
            {o.mark === m ? null : <input type="hidden" name="mark" value={m} />}
            <Button size="sm" variant={o.mark === m ? "default" : "outline"} aria-pressed={o.mark === m}>{m === "keep" ? (o.mark === m ? "Kept" : "Keep") : o.mark === m ? "Dropped" : "Drop"}</Button>
          </form>
        ))}
      </div>
    );

  return (
    <section className="max-w-6xl space-y-6">
      {working || pricing ? <RefreshWhileWorking /> : null}
      <div>
        <h1 className="text-2xl font-semibold">Narrow it down</h1>
        <p className="max-w-3xl text-sm">{brief.idea}</p>
        <p className="text-sm text-muted-foreground">{describeWhen(brief.when)} · {brief.party.travelers.join("; ")}</p>
      </div>
      <ErrorBanner error={error} />

      {idle ? (
        <details className="rounded-md border p-4">
          <summary className="cursor-pointer text-sm font-medium">Change dates or any other dial</summary>
          <form action={changeDialsAction} className="mt-4 space-y-4">
            {hidden}
            <PlanDials key={JSON.stringify(brief)} start={dialValues(brief)} today={today} open />
            <FormFeedback ask={feedbackAction} about="trip" label="Get feedback on this" names={DIAL_NAMES} />
            <SubmitButton pending="Saving…" className={buttonVariants({ size: "sm" })}>Save</SubmitButton>
            <p className="text-xs text-muted-foreground">Saved dials count from the next round on. What is below stays.</p>
          </form>
        </details>
      ) : null}

      {routes.length ? (
        <div className="flex gap-2" role="group" aria-label="Step">
          {(["ideas", "routes"] as const).map((s) =>
            (s === "ideas" ? ideas : routes).length ? (
              <form key={s} action={showStageAction}>
                {hidden}
                <input type="hidden" name="stage" value={s} />
                <Button size="sm" variant={stage === s ? "secondary" : "ghost"} aria-pressed={stage === s}>{s === "ideas" ? `1. Ideas (${ideas.length})` : `2. Routes (${routes.length})`}</Button>
              </form>
            ) : null,
          )}
        </div>
      ) : null}

      {working ? <p role="status" className="text-sm">{WORKING[job.kind]}</p> : null}
      {(request.error && !working) || stuck ? <p role="alert" className="text-sm text-destructive">{stuck ? "This took too long and stopped." : request.error}</p> : null}
      {used ? <p className="text-sm">You already made a trip from this. It&apos;s on the <Link className="underline" href="/trips">Trips page</Link>.</p> : null}
      {idle && (request.status === "failed" || stuck || request.error) ? round("again", "Try again") : null}

      {idle && open.length ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-primary/40 bg-primary/5 p-3">
          <p className="min-w-60 flex-1 text-sm"><strong>Next:</strong> {planNextStep(request)}</p>
          {stage === "ideas" ? (
            <>
              {kept ? round("routes", kept === 1 ? "Build routes for it" : `Build routes for ${Math.min(kept, 4)}`, buttonVariants({ size: "sm" })) : null}
              {round("ideas", "More ideas")}
            </>
          ) : (
            round("routes", "More routes")
          )}
          <form action={sayInPlanAction}>
            {hidden}
            <input type="hidden" name="text" value={stage === "ideas" ? "Which of these should we go for, and why?" : "Help us decide. Which route should we choose, and why?"} />
            <Button size="sm" variant="outline">Ask Claude to pick</Button>
          </form>
        </div>
      ) : null}

      {used || brief.distance === "drive" ? null : (
        <FareList
          requestId={id}
          back={back}
          fares={fares}
          limit={brief.maxFare ?? null}
          people={brief.party.travelers.length}
          ready={canPrice}
          busy={working}
          actions={{ look: lookForFaresAction, watch: watchFaresAction, hide: hideFareAction, around: planAroundFareAction, book: bookFareAction }}
        />
      )}

      <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
        {open.map((o) =>
          "where" in o ? (
            <IdeaCard key={o.id} idea={o} budget={brief.budget} perks={perks} actions={markButtons(o)} />
          ) : (
            <RouteCard
              key={o.id}
              route={o}
              costs={costs.get(o.id)!}
              brief={brief}
              today={today}
              perks={perks}
              cards={cards}
              canPrice={canPrice}
              pricing={isPricing(o)}
              choosable={idle}
              busy={working}
              actions={markButtons(o)}
              hidden={hidden}
              adjust={adjustRouteAction}
              choose={chooseRouteAction}
            />
          ),
        )}
      </div>
      {dropped.length ? (
        <details>
          <summary className="cursor-pointer text-sm text-muted-foreground">Dropped ({dropped.length})</summary>
          <ul className="mt-2 divide-y text-sm">
            {dropped.map((o) => <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2">{o.title}{"where" in o ? `, ${(o as PlanIdea).where}` : ""}{markButtons(o)}</li>)}
          </ul>
        </details>
      ) : null}

      {options.length ? (
        <Card id="chat">
          <CardHeader>
            <CardTitle>Talk it through</CardTitle>
            <CardDescription>Say what you like or don&apos;t. Claude can mark options, change dials, and look for more. You both see this.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <ul className="space-y-2">
              {messages.map((m) => (
                <li key={m.id} className={`max-w-prose whitespace-pre-wrap rounded-md border p-3 ${m.from === "claude" ? "bg-muted" : "ml-auto"}`}>
                  <div className="text-xs text-muted-foreground">{m.from === "claude" ? "Claude" : m.from === viewer ? "You" : "Your partner"}</div>
                  {m.text}
                </li>
              ))}
            </ul>
            {used ? null : (
              <form action={sayInPlanAction} className="space-y-2" key={messages.length}>
                {hidden}
                <Field label="Your message"><textarea name="text" required maxLength={1500} className={`${textareaCls} w-full`} placeholder="Less walking, and what if we went a week later?" /></Field>
                <SubmitButton pending="Sending…" className={buttonVariants({ size: "sm" })}>Send</SubmitButton>
              </form>
            )}
          </CardContent>
        </Card>
      ) : null}

      {perks.programs.length || cards.size ? (
        <Card>
          <CardHeader>
            <CardTitle>What your cards can do here</CardTitle>
            <CardDescription>From the cards in Finance. Keep your balances up to date under <Link className="underline" href="/trips/points">Points</Link>.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 text-sm md:grid-cols-3">
            <div>
              <h2 className="font-medium">Earn the most points</h2>
              <ul>
                {TYPICAL.map((t) => {
                  const a = cards.get(t.ref);
                  return a?.points || a?.instead ? <li key={t.ref}>{t.label}: {a.points ? a.points.card : a.instead!.card}{a.points && a.instead ? <span className="text-muted-foreground"> ({a.instead.card} {a.instead.why === "bonus" ? "helps finish a sign-up bonus" : "gives more back in cash"})</span> : null}</li> : null;
                })}
              </ul>
            </div>
            <div>
              <h2 className="font-medium">Points you can spend</h2>
              <ul>
                {perks.programs.map((p) => {
                  const names = [...new Set(p.from.flatMap((f) => f.cards))];
                  return <li key={p.program}>{p.label}{names.length ? <span className="text-muted-foreground"> with {names.join(", ")}</span> : null}</li>;
                })}
              </ul>
            </div>
            {perks.lounges.length ? (
              <div>
                <h2 className="font-medium">Lounges</h2>
                <ul>{perks.lounges.map((l) => <li key={l.card}>{l.lounges}<span className="text-muted-foreground"> with {l.card}</span></li>)}</ul>
                <p className="text-muted-foreground">Guest limits differ. Check that all of you get in.</p>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {options.length ? (
        <div className="space-y-1 text-xs text-muted-foreground">
          {sources.length ? (
            <details>
              <summary className="cursor-pointer">Pages Claude read ({sources.length})</summary>
              <ul className="mt-1">{sources.map((s) => <li key={s.url}><a className="underline" href={s.url} target="_blank" rel="noreferrer noopener">{s.title ?? s.url}</a></li>)}</ul>
            </details>
          ) : (
            <p>Claude couldn&apos;t check facts online this time, so confirm seasons and flights before booking.</p>
          )}
        </div>
      ) : null}
      {idle ? <form action={deletePlanAction}>{hidden}<Button size="sm" variant="ghost">Delete this plan</Button></form> : null}
      {perks.programs.length === 0 && options.length ? <Badge variant="outline">No points cards found in Finance</Badge> : null}
    </section>
  );
}
