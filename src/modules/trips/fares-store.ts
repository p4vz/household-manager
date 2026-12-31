import "server-only";
import { and, eq, gte, inArray, isNotNull, isNull, lt, ne, or, sql, type InferSelectModel } from "drizzle-orm";
import { db } from "@/core/db/client";
import { serpSearch } from "@/core/net/serpapi";
import { addDays, householdTimeZone, zonedParts } from "@/core/time/zoned";
import { judgeFares, readWish } from "./ai-plan";
import { archiveTrip, cancelTrip, createTripWithStops, publishTrip } from "./api";
import { ANYWHERE, FARE_TEXT, byWorth, dealsParams, exploreParams, exploresFor, fareReason, flightsPage, keptTargets, nightsAway, pairsFor, readDeals, readExplore, roundCost, wishKey, type Fare, type FareTarget } from "./fares";
import { getPlanRequest } from "./funnel";
import { noonOn, type PlanBrief } from "./planning";
import { isNewDeal } from "./prices";
import { pricesReady } from "./prices-store";
import { calendarParams, calendarRange, homeAirports, readCalendar } from "./quotes";
import { fareOn, partyCounts } from "./quotes-store";
import { tripsFareFinds as finds, tripsFareSearches as searches, tripsItineraryItems, tripsPlanRequests as requests } from "./schema";
import { tasteNotes } from "./tastes-store";
import { leaveWindows, nightsRange } from "./when";

/**
 * The app looking for fares on its own, for every plan that isn't a trip yet.
 * Each look: read the wish (only when it changed), search, let the AI judge
 * which places suit them, then confirm the best one with a second search on
 * its exact dates. Only confirmed fares are announced.
 */

const todayHere = (now: Date) => zonedParts(now, householdTimeZone()).date;
type Search = InferSelectModel<typeof searches>;
export type FareFind = InferSelectModel<typeof finds>;
type Request = NonNullable<Awaited<ReturnType<typeof getPlanRequest>>>;

/** Every plan gets one, including plans from before this existed. */
async function searchFor(requestId: string): Promise<Search> {
  await db().insert(searches).values({ requestId }).onConflictDoNothing();
  const [row] = await db().select().from(searches).where(eq(searches.requestId, requestId));
  return row;
}

export async function watchFares(requestId: string, on: boolean) {
  await searchFor(requestId);
  await db().update(searches).set({ on }).where(eq(searches.requestId, requestId));
}

/** Not this place: gone from the list, and not announced again. */
export async function hideFare(findId: string) {
  const [f] = await db().select().from(finds).where(eq(finds.id, findId));
  if (f) await db().update(finds).set({ hidden: true }).where(and(eq(finds.requestId, f.requestId), eq(finds.to, f.to)));
}

const planTargets = (r: Request, s: Search): FareTarget[] => {
  const kept = keptTargets(r.ideas, r.routes);
  return kept.length ? kept : s.scope.targets;
};

/** Plans whose fares are being watched, longest unlooked first, with what a look may cost. */
export async function watchedPlans(): Promise<{ id: string; lastTriedOn: string | null; cost: number }[]> {
  const rows = await db().select({ id: requests.id }).from(requests).where(ne(requests.status, "used"));
  const all = [];
  for (const { id } of rows) {
    const [s, r] = [await searchFor(id), await getPlanRequest(id)];
    // Driving there needs no fares.
    if (r && s.on && r.brief.distance !== "drive") all.push({ id, lastTriedOn: s.lastTriedOn, cost: roundCost(planTargets(r, s).length, s.scope.region) });
  }
  return all.sort((a, b) => (a.lastTriedOn ?? "").localeCompare(b.lastTriedOn ?? ""));
}

/** Nights to ask the calendar about. An open length takes turns. */
function nightsFor(b: PlanBrief, round: number): number {
  const { min, max } = nightsRange(b.when);
  const choices = b.when.days == null ? [7, 10, 5] : [Math.round((min + max) / 2), min, max];
  return choices[Math.floor(round / 3) % choices.length];
}

/** One look. At most one a day per plan, unless forced. */
export async function lookForFares(requestId: string, now = new Date(), force = false): Promise<"ok" | "failed" | "skipped"> {
  if (!(await pricesReady())) return "skipped";
  const request = await getPlanRequest(requestId);
  if (!request || request.status === "used") return "skipped";
  await searchFor(requestId);
  const today = todayHere(now);
  // Claimed first, so overlapping runs don't pay for the same look.
  const [s] = await db()
    .update(searches)
    .set({ lastTriedOn: today, round: sql`${searches.round} + 1` })
    .where(and(eq(searches.requestId, requestId), eq(searches.on, true), force ? undefined : or(isNull(searches.lastTriedOn), lt(searches.lastTriedOn, today))))
    .returning();
  if (!s) return "skipped";
  const done = async (lastError: string | null) => {
    await db().update(searches).set({ lastError }).where(eq(searches.requestId, requestId));
    return lastError ? ("failed" as const) : ("ok" as const);
  };
  try {
    return await done(await look(request, s, today));
  } catch (err) {
    console.error(`[trips] fare search failed: ${err instanceof Error ? err.message : err}`);
    return done("The fare search broke off. It tries again by itself.");
  }
}

/** Returns a sentence when nothing was found. */
async function look(request: Request, s: Search, today: string): Promise<string | null> {
  const b = request.brief;
  const home = homeAirports(b.flyFrom);
  if (!home.length) return "Give your home airports as three-letter codes, such as PHL.";
  const windows = leaveWindows(b.when, today);
  const party = partyCounts(b.party.travelers);
  const people = party.adults + party.childAges.length;

  let scope = s.scope;
  if (s.scopeOf !== wishKey(b)) {
    try {
      scope = await readWish(b);
      await db().update(searches).set({ scope, scopeOf: wishKey(b) }).where(eq(searches.requestId, s.requestId));
    } catch (err) {
      // Without the AI every deal counts; the wish is read next time.
      console.warn(`[trips] reading the wish failed: ${err instanceof Error ? err.message : err}`);
      scope = ANYWHERE;
    }
  }
  const targets = planTargets(request, { ...s, scope });
  const nights = nightsFor(b, s.round);
  let found: Fare[] = [];
  let problem: string | null = null;
  if (targets.length) {
    const range = calendarRange(windows, "", today);
    const calendar = async ({ from, to }: { from: string; to: FareTarget }, nonstop: boolean): Promise<Fare[]> => {
      const a = await serpSearch(calendarParams({ from, to: to.code, nights, range, nonstop, ...party }));
      if ("error" in a) {
        problem = a.error;
        return [];
      }
      return readCalendar(a.body, windows)
        .slice(0, 3)
        .map((d) => ({ place: to.name, country: "", from, to: to.code, leave: d.leave, back: addDays(d.leave, nights), price: d.price, usual: null, stops: nonstop ? 0 : null, minutes: null, airline: "", url: flightsPage({ from, to: to.code, leave: d.leave, back: addDays(d.leave, nights) }) }));
    };
    const pairs = pairsFor(home, targets, s.round - 1);
    found = (await Promise.all(pairs.map((p) => calendar(p, true)))).flat();
    if (!found.length && !b.nonstop) found = await calendar(pairs[0], false);
  } else if (scope.region) {
    const { region } = scope;
    const answers = await Promise.all(
      exploresFor(home, windows, nights, s.round - 1).map(async (x): Promise<Fare[]> => {
        const a = await serpSearch(exploreParams(b, region, x, party));
        if ("error" in a) {
          problem = a.error;
          return [];
        }
        return readExplore(a.body, b, scope, x);
      }),
    );
    found = answers.flat();
  } else {
    const a = await serpSearch(dealsParams(b, home, windows, party));
    if ("error" in a) problem = a.error;
    else found = readDeals(a.body, b, scope, windows);
  }

  const old = await db().select().from(finds).where(eq(finds.requestId, s.requestId));
  const dropped = new Set([...old.filter((f) => f.hidden).map((f) => f.to), ...request.ideas.filter((i) => i.mark === "drop").map((i) => i.airport).filter((c) => !targets.some((t) => t.code === c))]);
  found = [...new Map(found.filter((f) => !dropped.has(f.to)).map((f) => [[f.from, f.to, f.leave, f.back].join(), f])).values()];
  if (!found.length) return problem ?? "No fares fit these dates today. Looser dates or one more home airport would help.";

  type Kept = Fare & { fit: FareFind["fit"]; why: string; confirmed: boolean };
  let kept: Kept[] = found.map((f) => ({ ...f, fit: null, why: "", confirmed: false }));
  // A place they named or kept needs no judging.
  if (!targets.length) {
    try {
      const verdicts = await judgeFares(b, await tasteNotes(b.travelerIds ?? null), found);
      kept = kept.map((f, i) => ({ ...f, ...(verdicts.get(i) ?? {}) })).filter((f) => f.fit !== "poor");
    } catch (err) {
      console.warn(`[trips] judging fares failed: ${err instanceof Error ? err.message : err}`);
    }
  }
  // Cheap flights to places that don't suit them only get in the way, and confirming one wastes searches.
  if (!kept.length) return "Google had cheap flights today, but none to a place that suits this trip.";
  const limit = b.maxFare ?? null;
  const affordable = limit == null ? [] : kept.filter((f) => f.price <= limit);
  const best = [...(affordable.length ? affordable : kept)].sort(byWorth)[0];
  const sure = await fareOn({ kind: "flight", from: [best.from], to: [best.to], depart: best.leave, return: best.back, maxStops: best.stops, ...party });
  let typicalLow: number | null = null;
  if ("total" in sure) {
    // Deals might be listed per person. When this one was, so were the others in the same answer.
    const each = people > 1 && sure.total >= best.price * 1.4 && !targets.length;
    if (each) kept = kept.map((f) => ({ ...f, price: f.price * people, usual: f.usual == null ? null : f.usual * people }));
    kept = kept.map((f) => (f.from === best.from && f.to === best.to && f.leave === best.leave && f.back === best.back ? { ...f, price: sure.total, confirmed: true, airline: sure.airline || f.airline, url: sure.url } : f));
    typicalLow = sure.typicalLow;
  }

  await db()
    .insert(finds)
    .values(kept.map((f) => ({ ...f, requestId: s.requestId, seenOn: today })))
    .onConflictDoUpdate({
      target: [finds.requestId, finds.from, finds.to, finds.leave, finds.back],
      set: Object.fromEntries((["price", "usual", "stops", "minutes", "airline", "url", "seen_on", "confirmed", "fit", "why"] as const).map((c) => [c === "seen_on" ? "seenOn" : c, sql.raw(`excluded."${c}"`)])),
    });
  await db().delete(finds).where(and(eq(finds.requestId, s.requestId), eq(finds.hidden, false), or(lt(finds.seenOn, addDays(today, -14)), lt(finds.leave, today))));

  const top = kept.find((f) => f.confirmed);
  const about = targets.length ? targets.map((t) => t.code).sort().join("/") : "anywhere";
  const history = [...s.history.filter((h) => h.on !== today), ...(top ? [{ on: today, price: top.price, about }] : [])].slice(-120);
  // Deals to different places can't be compared day by day, so only a watched place has a "recent fare".
  const earlier = targets.length ? s.history.filter((h) => h.about === about && h.on !== today).map((h) => h.price) : [];
  const reason = top ? fareReason({ ...top, typicalLow }, limit, earlier) : null;
  const last = s.dealPrice != null && s.dealOn ? { price: s.dealPrice, on: s.dealOn } : null;
  await db()
    .update(searches)
    .set({
      history,
      ...(top && reason && isNewDeal(top.price, last, today) ? { dealPrice: top.price, dealOn: today, dealReason: reason, dealLabel: `${top.from} to ${top.place}, ${short(top.leave)} to ${short(top.back)}` } : {}),
    })
    .where(eq(searches.requestId, s.requestId));
  return null;
}

const short = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { day: "numeric", month: "short", timeZone: "UTC" });

/** What a plan's page shows about its fares. */
export async function planFares(request: Request, today: string) {
  const s = await searchFor(request.id);
  const rows = await db().select().from(finds).where(and(eq(finds.requestId, request.id), eq(finds.hidden, false), or(isNull(finds.fit), ne(finds.fit, "poor")), gte(finds.leave, today)));
  const targets = planTargets(request, s);
  const relevant = targets.length ? rows.filter((f) => targets.some((t) => t.code === f.to)) : rows;
  const list = relevant.sort((a, b) => byWorth(a, b));
  return {
    on: s.on,
    looking: targets.length ? `Flights to ${targets.map((t) => t.name).join(" or ")}` : s.scope.note || "Deals from your airports to anywhere that suits you",
    lastTriedOn: s.lastTriedOn,
    error: s.lastError,
    finds: [...list.filter((f) => f.confirmed), ...list.filter((f) => !f.confirmed)].slice(0, 8),
    cheapest: list.filter((f) => f.confirmed).reduce<FareFind | null>((a, f) => (!a || f.price < a.price ? f : a), null),
    lowest: s.history.filter((h) => h.about === (targets.length ? targets.map((t) => t.code).sort().join("/") : "anywhere")).reduce<Search["history"][number] | null>((a, h) => (!a || h.price < a.price ? h : a), null),
  };
}

/** The best confirmed fare of each plan, for the list of plans. */
export async function bestFares(requestIds: string[], today: string): Promise<Map<string, FareFind>> {
  if (!requestIds.length) return new Map();
  const rows = await db().select().from(finds).where(and(inArray(finds.requestId, requestIds), eq(finds.confirmed, true), eq(finds.hidden, false), gte(finds.leave, today)));
  return new Map(rows.filter((f) => f.fit !== "poor").sort((a, b) => b.price - a.price).map((f) => [f.requestId, f]));
}

/** Fresh fare deals for phone notifications. */
export async function listFareDeals(today: string) {
  const rows = await db()
    .select({ s: searches })
    .from(searches)
    .innerJoin(requests, eq(requests.id, searches.requestId))
    .where(and(ne(requests.status, "used"), eq(searches.on, true), isNotNull(searches.dealOn), gte(searches.dealOn, addDays(today, -1))));
  return rows.map(({ s }) => ({
    key: `deals:fare:${s.requestId}:${s.dealOn}:${s.dealPrice}`,
    line: `${s.dealLabel} is $${s.dealPrice!.toLocaleString("en-US")} for everyone, ${FARE_TEXT[s.dealReason!]}`,
    url: `/trips/plan/${s.requestId}#fares`,
  }));
}

/** They bought it: the plan becomes a trip around these flights, and hotels are next. */
export async function bookFare(findId: string, input: { paid: number | null; arriveOn: string }): Promise<{ id: string; slug: string }> {
  const [f] = await db().select().from(finds).where(eq(finds.id, findId));
  const request = f ? await getPlanRequest(f.requestId) : null;
  if (!f || !request) throw new Error("That fare is gone");
  if (input.arriveOn < f.leave || input.arriveOn >= f.back) throw new Error("The day you arrive has to be between the two flights");
  const claimed = await db().update(requests).set({ status: "used" }).where(and(eq(requests.id, request.id), ne(requests.status, "used"))).returning({ id: requests.id });
  if (!claimed.length) throw new Error("This plan was already used");
  const { brief: b } = request;
  let made: string | null = null;
  try {
    const trip = await createTripWithStops({
      name: f.place,
      startDate: f.leave,
      endDate: f.back,
      budget: b.budget,
      notes: b.idea,
      planning: { pace: b.pace, split: b.split, mustDos: b.mustDos, avoid: b.avoid, party: b.party, travelerIds: b.travelerIds },
      stops: [{ place: f.place, country: f.country || null, arriveOn: input.arriveOn, departOn: f.back }],
    });
    made = trip.id;
    const [home, there] = [householdTimeZone(), trip.stops[0]?.timezone ?? null];
    const flight = { tripId: trip.id, kind: "flight" as const, allDay: true, firmness: "fixed" as const, bookingStatus: "booked" as const, provider: f.airline || null };
    await db()
      .insert(tripsItineraryItems)
      .values([
        { ...flight, title: `Flight ${f.from} to ${f.to}`, startsAt: noonOn(f.leave, home), endsAt: input.arriveOn > f.leave ? noonOn(input.arriveOn, there) : null, timezone: home, endTimezone: input.arriveOn > f.leave ? there : null, cost: input.paid ?? f.price, notes: "The cost covers both flights." },
        { ...flight, title: `Flight ${f.to} to ${f.from}`, startsAt: noonOn(f.back, there), timezone: there, cost: null },
        { tripId: trip.id, destinationId: trip.stops[0].id, kind: "lodging", title: `Stay in ${f.place}`, startsAt: noonOn(input.arriveOn, there), endsAt: noonOn(f.back, there), timezone: there, endTimezone: there, allDay: true, firmness: "fixed", bookingStatus: "needs_booking" },
      ]);
    await db().update(requests).set({ tripId: trip.id }).where(eq(requests.id, request.id));
    await publishTrip(trip.id);
    return { id: trip.id, slug: trip.slug };
  } catch (err) {
    if (made) {
      await cancelTrip(made);
      await archiveTrip(made);
    }
    await db().update(requests).set({ status: request.status === "working" ? "ready" : request.status }).where(eq(requests.id, request.id));
    throw err;
  }
}

/** Dials set to one fare's dates and airport, for routes built around it. */
export async function fareDials(findId: string): Promise<{ requestId: string; dials: Partial<PlanBrief> } | null> {
  const [f] = await db().select().from(finds).where(eq(finds.id, findId));
  const r = f ? await getPlanRequest(f.requestId) : null;
  if (!f || !r) return null;
  const n = nightsAway(f);
  const idea = r.brief.idea.toLowerCase().includes(f.place.toLowerCase()) ? r.brief.idea : `${f.place}. ${r.brief.idea}`.slice(0, 1500);
  return { requestId: r.id, dials: { idea, flyFrom: f.from, when: { ...r.brief.when, mode: "around", around: f.leave, plusMinus: 0, days: n + 1, daysPlusMinus: 0 } } };
}
