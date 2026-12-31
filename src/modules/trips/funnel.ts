import "server-only";
import { and, asc, desc, eq, gte, ne, type InferSelectModel } from "drizzle-orm";
import { db } from "@/core/db/client";
import { addDays, householdTimeZone, zonedParts } from "@/core/time/zoned";
import { householdRewardCards } from "@/modules/finance/api";
import { answerChat, proposeIdeas, proposeRoutes, researchTrip, vetItems, type ChatAnswer, type PlanContext, type ToVet } from "./ai-plan";
import { archiveTrip, cancelTrip, createTripWithStops, publishTrip } from "./api";
import { geocodePlace } from "./external/weather";
import { isStale, partyOf } from "./planner";
import {
  addOptions,
  checkIdeas,
  checkRoutes,
  dateInWords,
  noonOn,
  readBrief,
  readRoute,
  routeNights,
  routeSlots,
  routeSteps,
  routeStops,
  vetKey,
  withNights,
  type Mark,
  type PlanBrief,
  type PlanIdea,
  type SavedRoute,
} from "./planning";
import { listPointsBalances } from "./points-store";
import { bestLeave, loungeAccess, pricedRoute, homeAirports, isRoundTrip, reachablePrograms, routeCosts } from "./quotes";
import { canPriceUnasked, priceRoute } from "./quotes-store";
import { tasteNotes } from "./tastes-store";
import {
  tripsFareFinds,
  tripsItineraryItems,
  tripsOpenSlots,
  tripsPlanMessages,
  tripsPlanRequests as requests,
  type PartyProfile,
  type PlanJob,
  type TripPlanning,
} from "./schema";
import { leaveWindows, monthsAhead, nightsRange } from "./when";

/**
 * From a loose wish to a trip, as a funnel: about six ideas, a few routes for
 * the ones they keep, then one route becomes the trip. Both members can mark
 * options, turn any dial and chat at every step. New rounds are added to what
 * is there; nothing is thrown away.
 */

export type PlanInput = Omit<PlanBrief, "party" | "travelerIds"> & {
  /** Who is going, from the travellers list. */
  travelerIds: string[];
  /** Used only while the travellers list is empty. */
  adults: number;
  childAges: number[];
};

type Row = InferSelectModel<typeof requests>;
const todayHere = (now = new Date()) => zonedParts(now, householdTimeZone()).date;
const read = (r: Row): Row => ({ ...r, brief: readBrief(r.brief), routes: r.routes.map(readRoute) });

/** Changes one request while nothing else can, so two people tapping at once both count. */
async function edit(id: string, change: (r: Row) => Partial<Row> | null): Promise<Row | null> {
  return db().transaction(async (tx) => {
    const [row] = await tx.select().from(requests).where(eq(requests.id, id)).for("update");
    const set = row ? change(read(row)) : null;
    if (!set) return null;
    const [saved] = await tx.update(requests).set(set).where(eq(requests.id, id)).returning();
    return read(saved);
  });
}

const editRoute = (id: string, routeId: string, change: (r: SavedRoute) => SavedRoute) =>
  edit(id, (r) => (r.routes.some((x) => x.id === routeId) ? { routes: r.routes.map((x) => (x.id === routeId ? change(x) : x)) } : null));

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export async function startPlan({ travelerIds, adults, childAges, ...input }: PlanInput): Promise<string> {
  // Nobody on file means nobody's diet is on file either, so assume the coeliac diet applies.
  const party: PartyProfile = travelerIds.length
    ? await partyOf(travelerIds, leaveWindows(input.when, todayHere())[0].from)
    : { travelers: [...Array<string>(adults).fill("adult"), ...childAges.map((a) => `child, age ${a}`)], glutenFree: true };
  if (party.travelers.length === 0) throw new Error("Choose who is going");
  const [row] = await db()
    .insert(requests)
    .values({ brief: { ...input, party, travelerIds }, stage: "ideas", job: { kind: "ideas" }, startedAt: new Date() })
    .returning({ id: requests.id });
  return row.id;
}

export async function getPlanRequest(id: string) {
  const [row] = await db().select().from(requests).where(eq(requests.id, id));
  return row ? read(row) : null;
}

/** Requests not turned into a trip yet, newest first. */
export async function listPlanRequests() {
  return (await db().select().from(requests).where(ne(requests.status, "used")).orderBy(desc(requests.createdAt)).limit(10)).map(read);
}

export async function deletePlan(id: string) {
  await db().delete(requests).where(eq(requests.id, id));
}

export async function listPlanMessages(requestId: string) {
  return db().select().from(tripsPlanMessages).where(eq(tripsPlanMessages.requestId, requestId)).orderBy(asc(tripsPlanMessages.createdAt), asc(tripsPlanMessages.id));
}

/** The dials, any time. Nothing runs until they ask for more. */
export async function changeDials(id: string, dials: Partial<Omit<PlanBrief, "party" | "travelerIds">>) {
  await edit(id, (r) => ({ brief: { ...r.brief, ...dials } }));
}

export async function markOption(id: string, optionId: string, mark: Mark) {
  const set = <T extends { id: string; mark: Mark }>(xs: T[]) => xs.map((x) => (x.id === optionId ? { ...x, mark } : x));
  await edit(id, (r) => ({ ideas: set(r.ideas), routes: set(r.routes) }));
}

export async function showStage(id: string, stage: "ideas" | "routes") {
  await edit(id, (r) => (r.status === "used" ? null : { stage }));
}

/** Nights in each place and the leaving date for one route. Old prices stay on file but stop counting. */
export async function adjustRoute(id: string, routeId: string, input: { nights: number[]; leave: string | null }) {
  if (input.leave && input.leave <= todayHere()) throw new Error("Pick a leaving date in the future");
  await editRoute(id, routeId, (r) => ({ ...withNights(r, input.nights), leave: input.leave }));
}

// ---------------------------------------------------------------------------
// Background work
// ---------------------------------------------------------------------------

/** Starts a round, unless one is running. False: nothing was started. */
export async function askForRound(id: string, job: PlanJob | "again"): Promise<boolean> {
  const row = await edit(id, (r) => {
    if (r.status === "used" || (r.status === "working" && !isStale(r.startedAt))) return null;
    const next = job === "again" ? r.job : job;
    return { status: "working", startedAt: new Date(), error: null, job: next, ...(next.kind === "chat" ? {} : { stage: next.kind }) };
  });
  return row != null;
}

/** Adds a message and asks Claude to answer it. The message is kept even while Claude is busy. */
export async function sayInPlan(id: string, from: "user1" | "user2", text: string): Promise<boolean> {
  await db().insert(tripsPlanMessages).values({ requestId: id, from, text, createdAt: new Date() });
  return askForRound(id, { kind: "chat" });
}

/** What the household's cards can do on a trip. Names of programs and networks only; no balances. */
export async function cardPerks() {
  const [cards, balances] = await Promise.all([householdRewardCards(), listPointsBalances()]);
  return { programs: reachablePrograms(cards, balances), lounges: loungeAccess(cards) };
}

async function contextFor(id: string): Promise<PlanContext> {
  const [request] = await db().select().from(requests).where(eq(requests.id, id));
  const [perks, messages, tastes, fares] = await Promise.all([
    cardPerks(),
    listPlanMessages(id),
    // An empty list: nobody was on file when this was asked, so everyone counts.
    tasteNotes(request?.brief.travelerIds?.length ? request.brief.travelerIds : null),
    db().select().from(tripsFareFinds).where(and(eq(tripsFareFinds.requestId, id), eq(tripsFareFinds.hidden, false), gte(tripsFareFinds.leave, todayHere()))).orderBy(desc(tripsFareFinds.confirmed), asc(tripsFareFinds.price)).limit(8),
  ]);
  return {
    tastes,
    faresFound: fares.map((f) => ({ to: [f.place, f.country].filter(Boolean).join(", "), from: f.from, leave: dateInWords(f.leave), home: dateInWords(f.back), totalUsd: f.price, stops: f.stops, sure: f.confirmed })),
    pointsPrograms: perks.programs.map((p) => p.label),
    loungeAccess: [...new Set(perks.lounges.map((l) => l.lounges))],
    chat: messages.slice(-12).map((m) => ({ from: m.from === "claude" ? "planner" : "family", text: m.text })),
  };
}

/** Points uses only for programs the household can really reach. */
const usable = <T extends { points: { program: string }[] }>(x: T, programs: string[]): T => ({ ...x, points: x.points.filter((p) => programs.includes(p.program)).slice(0, 5) });

/** Does the slow part, then answers anything said meanwhile. Run after the response is sent; the page checks back. */
export async function runPlan(id: string): Promise<void> {
  const began = new Date();
  await runRound(id);
  const last = (await listPlanMessages(id)).at(-1);
  if (last && last.from !== "claude" && last.createdAt > began && (await askForRound(id, { kind: "chat" }))) await runPlan(id);
}

async function runRound(id: string): Promise<void> {
  const request = await getPlanRequest(id);
  if (!request || request.status !== "working") return;
  let attempt = request.startedAt.getTime();
  // Only the current attempt may write. Saving restarts the clock, so a long job isn't taken for dead halfway.
  const save = async (change: (r: Row) => Partial<Row>) => {
    const startedAt = new Date();
    const row = await edit(id, (r) => (r.status === "working" && r.startedAt.getTime() === attempt ? { startedAt, ...change(r) } : null));
    if (row) attempt = row.startedAt.getTime();
    return row;
  };
  const fail = (error: string) => save((r) => ({ status: r.ideas.length || r.routes.length ? "ready" : "failed", error }));
  try {
    let job = request.job;
    if (job.kind === "chat") {
      const next = await runChat(request, save);
      if (!next) return;
      job = next;
    }
    if (job.kind === "ideas") await runIdeas(id, save, fail);
    if (job.kind === "routes") await runRoutes(id, job.ideaIds, save, fail);
  } catch (err) {
    console.error(`[trips] planning failed: ${err instanceof Error ? err.message : err}`);
    await fail("Claude couldn't finish. Try again in a minute, or check the AI connection in Settings.");
  }
}

type Save = (change: (r: Row) => Partial<Row>) => Promise<Row | null>;
type Fail = (error: string) => Promise<unknown>;

const mergeSources = (a: Row["sources"], b: Row["sources"]) => [...new Map([...b, ...a].map((s) => [s.url, s])).values()].slice(0, 40);

async function runIdeas(id: string, save: Save, fail: Fail) {
  const [request, ctx] = [(await getPlanRequest(id))!, await contextFor(id)];
  const { facts, sources } = await researchTrip(request.brief, ctx, null);
  const fresh = checkIdeas(await proposeIdeas(request.brief, ctx, facts, request.ideas), facts).map((i) => usable(i, ctx.pointsPrograms));
  if (!fresh.length) return fail("No ideas came back. Try again, or change the wish.");
  await save((r) => ({ status: "ready", error: null, ideas: addOptions("i", r.ideas, fresh) as PlanIdea[], sources: mergeSources(r.sources, sources) }));
}

async function runRoutes(id: string, ideaIds: string[], save: Save, fail: Fail) {
  const [request, ctx] = [(await getPlanRequest(id))!, await contextFor(id)];
  const picked = request.ideas.filter((i) => (ideaIds.length ? ideaIds.includes(i.id) : i.mark === "keep")).slice(0, 4);
  const { facts, sources } = await researchTrip(request.brief, ctx, picked);
  const answer = await proposeRoutes(request.brief, ctx, facts, picked, request.routes);
  const sound = checkRoutes(answer, nightsRange(request.brief.when)).map((r) => usable(r, ctx.pointsPrograms));
  if (!sound.length) return fail("No route came back that hangs together. Try again, or change the request.");
  const blank = { leave: null, vetted: null, prices: null, pricingSince: null };
  // Shown at once; the checks on each place follow.
  const row = await save((r) => ({ routes: addOptions("r", r.routes, sound.map((s) => ({ ...s, ...blank }))) as SavedRoute[], sources: mergeSources(r.sources, sources) }));
  if (!row) return;
  const fresh = row.routes.slice(0, sound.length);
  const checked = await Promise.all(fresh.map((r) => vetRoute(r, request.brief.party)));
  const done = await save((r) => ({
    status: "ready",
    error: null,
    routes: r.routes.map((x) => {
      const c = checked[fresh.findIndex((f) => f.id === x.id)];
      return c ? { ...x, stops: c.route.stops, keyPoints: c.route.keyPoints, vetted: c.route.vetted } : x;
    }),
    sources: mergeSources(r.sources, checked.flatMap((c) => c.sources)),
  }));
  if (done && (await canPriceUnasked())) for (const r of fresh) await checkRoutePrices(id, r.id);
}

/** Looks every named thing up again, and takes out sights and activities that turn out not to exist. */
async function vetRoute(route: SavedRoute, party: PartyProfile): Promise<{ route: SavedRoute; sources: Row["sources"] }> {
  const near = (i: number) => `${route.stops[i].place}, ${route.stops[i].country}`;
  const starts = route.stops.map((_, i) => route.arrivalDay + route.stops.slice(0, i).reduce((n, s) => n + s.nights, 0));
  const things: ToVet[] = [
    ...route.stops.map((s, i) => ({ name: s.place, kind: "place" as const, near: near(i) })),
    ...route.keyPoints.map((k) => ({ name: k.title, kind: "activity" as const, near: near(Math.max(0, starts.findLastIndex((d) => d <= k.day))) })),
    ...route.legs.flatMap((l, i) => (l.mode === "train" || l.mode === "ferry" ? [{ name: l.title, kind: "ticket" as const, near: near(Math.min(i, route.stops.length - 1)) }] : [])),
    ...route.stops.flatMap((s, i) => s.sights.map((x) => ({ name: x.name, kind: "sight" as const, near: near(i) }))),
  ].filter((x, i, all) => all.findIndex((o) => vetKey(o.name) === vetKey(x.name)) === i);
  try {
    const [{ found, sources }, places] = await Promise.all([vetItems(things, party), Promise.all(route.stops.map((s) => geocodePlace(s.place, s.country)))]);
    // A town on the map exists, whatever the search made of it.
    route.stops.forEach((s, i) => {
      const k = vetKey(s.place);
      if (places[i]) found[k] = { ...(found[k] ?? { url: "", price: null, priceNote: "" }), found: "yes" };
    });
    const real = (name: string) => found[vetKey(name)]?.found !== "no";
    return {
      route: { ...route, vetted: found, stops: route.stops.map((s) => ({ ...s, sights: s.sights.filter((x) => real(x.name)) })), keyPoints: route.keyPoints.filter((k) => real(k.title)) },
      sources: sources.filter((s) => s.url.startsWith("https://")),
    };
  } catch (err) {
    console.warn(`[trips] checking places failed: ${err instanceof Error ? err.message : err}`);
    return { route, sources: [] };
  }
}

/** What Claude is told about each option on the page. */
function optionsForChat(r: Row): object[] {
  if (r.stage === "ideas") {
    return r.ideas.slice(0, 16).map(({ id, mark, title, where, vibe, fit, summary, tradeOff, costLow, costHigh, days, travelHours, gettingThere, walking }) => ({
      id, marked: mark, title, where, vibe, fit, summary, tradeOff, costGuessUsd: [costLow, costHigh], days, travelHours, gettingThere, walking,
    }));
  }
  return r.routes.slice(0, 10).map((x) => {
    const c = routeCosts(x);
    return {
      id: x.id,
      marked: x.mark,
      title: x.title,
      summary: x.summary,
      tradeOff: x.tradeOff,
      stops: x.stops.map((s) => `${s.place}, ${s.nights} nights, ${s.vibe}, walking ${s.walking}`),
      gettingThere: x.gettingThere,
      keyPoints: x.keyPoints.map((k) => k.title),
      ...(c.checked ? { checkedTotalUsd: c.checked } : {}),
      totalWithGuessesUsd: c.total,
    };
  });
}

/** Turns Claude's answer about dials into ones that hold up. Anything odd is ignored. */
export function dialsFrom(brief: PlanBrief, d: ChatAnswer["dials"], today: string): PlanBrief {
  const within = (n: number | null, min: number, max: number) => (n != null && n >= min && n <= max ? Math.round(n) : null);
  const months = (d.months ?? []).filter((m) => monthsAhead(today, 24).includes(m));
  const around = d.around && /^\d{4}-\d{2}-\d{2}$/.test(d.around) && d.around > today && !Number.isNaN(Date.parse(d.around)) ? d.around : null;
  const when = { ...brief.when, days: within(d.days, 1, 45) ?? brief.when.days, plusMinus: within(d.plusMinus, 0, 60) ?? brief.when.plusMinus };
  return {
    ...brief,
    when: around ? { ...when, mode: "around", around } : months.length ? { ...when, mode: "months", months } : when,
    budget: within(d.budget, 1, 1_000_000) ?? brief.budget,
    maxFare: within(d.maxFare, 1, 1_000_000) ?? brief.maxFare ?? null,
    nonstop: d.nonstopOnly ?? brief.nonstop,
    maxTravelHours: within(d.maxTravelHours, 1, 40) ?? brief.maxTravelHours,
    bases: within(d.bases, 1, 10) ?? brief.bases,
    pace: d.pace ?? brief.pace,
    distance: d.distance ?? brief.distance,
    priority: d.priority ?? brief.priority,
    mustDos: d.mustDos?.slice(0, 1000) ?? brief.mustDos,
    avoid: d.avoid?.slice(0, 1000) ?? brief.avoid,
  };
}

/** Answers the chat. Returns the round to run next when they asked for one. */
async function runChat(request: Row, save: Save): Promise<PlanJob | null> {
  const answer = await answerChat(request.brief, await contextFor(request.id), request.stage, optionsForChat(request));
  const marks = new Map(answer.marks.map((m) => [m.id, m.mark]));
  const apply = <T extends { id: string; mark: Mark }>(xs: T[]) => xs.map((x) => ({ ...x, mark: marks.get(x.id) ?? x.mark }));
  const job: PlanJob | null = answer.next === "more_ideas" ? { kind: "ideas" } : answer.next === "build_routes" ? { kind: "routes", ideaIds: [] } : null;
  const saved = await save((r) => ({
    ideas: apply(r.ideas),
    routes: apply(r.routes),
    brief: dialsFrom(r.brief, answer.dials, todayHere()),
    error: null,
    ...(job ? { job, stage: job.kind === "ideas" ? ("ideas" as const) : ("routes" as const) } : { status: "ready" as const }),
  }));
  if (!saved) return null;
  await db().insert(tripsPlanMessages).values({ requestId: request.id, from: "claude", text: answer.reply.trim() || "Done.", createdAt: new Date() });
  return job;
}

const PRICING_MS = 10 * 60_000;
export const isPricing = (r: Pick<SavedRoute, "pricingSince">, now = Date.now()) => r.pricingSince != null && now - Date.parse(r.pricingSince) < PRICING_MS;

/** Looks up fares and stays for one route. Run after the response, like the rest. */
export async function checkRoutePrices(id: string, routeId: string): Promise<void> {
  const row = await getPlanRequest(id);
  const route = row?.routes.find((r) => r.id === routeId);
  if (!row || !route) return;
  const since = new Date().toISOString();
  await editRoute(id, routeId, (r) => ({ ...r, pricingSince: since }));
  let prices: SavedRoute["prices"] = null;
  try {
    prices = await priceRoute(route, row.brief, todayHere());
  } catch (err) {
    console.error(`[trips] pricing failed: ${err instanceof Error ? err.message : err}`);
  }
  await editRoute(id, routeId, (r) => (r.pricingSince === since ? { ...r, pricingSince: null, prices: prices ?? r.prices } : r));
}

// ---------------------------------------------------------------------------
// The narrow end
// ---------------------------------------------------------------------------

/** The date a route's form starts on. */
export function leaveFor(route: SavedRoute, brief: PlanBrief, today = todayHere()): string {
  return bestLeave(route, leaveWindows(brief.when, today));
}

/** Turns one route into a trip: places, key points, stays and open time, with checked prices where there are any. */
export async function chooseRoute(requestId: string, routeId: string, startDate: string): Promise<{ id: string; slug: string }> {
  const request = await getPlanRequest(requestId);
  const picked = request?.routes.find((r) => r.id === routeId);
  if (!request || !picked) throw new Error("Route not found");
  if (startDate <= todayHere()) throw new Error("Pick a leaving date in the future");
  const { brief } = request;
  const { route, from: priceFrom } = pricedRoute(picked, startDate);
  // Claim it first, so a double tap makes one trip.
  const claimed = await db()
    .update(requests)
    .set({ status: "used" })
    .where(and(eq(requests.id, requestId), eq(requests.status, "ready")))
    .returning({ id: requests.id });
  if (!claimed.length) throw new Error(request.status === "working" ? "Claude is still working on this. Wait for it to finish" : "This plan was already used");

  let made: string | null = null;
  try {
    const stops = routeStops(route, startDate);
    const from = picked.prices?.flight && "from" in picked.prices.flight ? homeAirports(picked.prices.flight.from) : homeAirports(brief.flyFrom);
    const fly = isRoundTrip(route) && from.length ? { from, to: route.airport, nonstop: brief.nonstop, maxFare: brief.maxFare ?? null } : null;
    const planning: TripPlanning = { pace: brief.pace, split: brief.split, mustDos: brief.mustDos, avoid: brief.avoid, party: brief.party, travelerIds: brief.travelerIds, fly };
    const trip = await createTripWithStops({
      name: route.title.slice(0, 120),
      startDate,
      endDate: addDays(startDate, routeNights(route)),
      budget: brief.budget,
      notes: route.summary,
      planning,
      stops,
    });
    made = trip.id;
    const zone = (i: number | null) => (i == null ? null : (trip.stops[i]?.timezone ?? null));
    const steps = routeSteps(route, startDate, priceFrom);
    const slots = routeSlots(route, startDate, brief.pace);
    await db().transaction(async (tx) => {
      await tx.insert(tripsItineraryItems).values(
        steps.map((s, i) => {
          // Journeys: leg i arrives at stop i. It starts from home, or from the stop before.
          const from = s.stop != null ? zone(s.stop) : i === 0 ? householdTimeZone() : zone(i - 1);
          const to = s.stop != null ? zone(s.stop) : i < stops.length ? zone(i) : householdTimeZone();
          return {
            tripId: trip.id,
            destinationId: s.stop == null ? null : trip.stops[s.stop].id,
            kind: s.kind,
            title: s.title.slice(0, 200),
            startsAt: noonOn(s.startOn, from),
            endsAt: s.endOn ? noonOn(s.endOn, to) : null,
            timezone: from,
            endTimezone: s.endOn ? to : null,
            allDay: true,
            firmness: s.firmness,
            bookingStatus: s.bookingStatus,
            bookingUrl: route.vetted?.[vetKey(s.title)]?.url || null,
            cost: s.cost,
            notes: s.notes || null,
          };
        }),
      );
      if (slots.length) {
        await tx.insert(tripsOpenSlots).values(slots.map((s) => ({ tripId: trip.id, destinationId: trip.stops[s.stop].id, onDate: s.date, part: s.part })));
      }
      await tx.update(requests).set({ tripId: trip.id }).where(eq(requests.id, requestId));
    });
    await publishTrip(trip.id);
    return { id: trip.id, slug: trip.slug };
  } catch (err) {
    if (made) {
      await cancelTrip(made);
      await archiveTrip(made);
    }
    await db().update(requests).set({ status: "ready" }).where(eq(requests.id, requestId));
    throw err;
  }
}

/** The one thing to do next on this page. */
export function planNextStep(r: Pick<Row, "stage" | "ideas" | "routes">): string {
  if (r.stage === "ideas") {
    const kept = r.ideas.filter((i) => i.mark === "keep").length;
    return kept === 0
      ? "Keep one to three ideas you like and drop the ones you don't. Changing your mind later is fine."
      : `You kept ${kept}. Build routes next, or look for more ideas first.`;
  }
  const left = r.routes.filter((x) => x.mark !== "drop");
  const kept = left.filter((x) => x.mark === "keep");
  if (kept.length === 1) return `You kept "${kept[0].title}". Make it your trip when you're both happy with it. Nothing is booked yet.`;
  return left.length > 1 ? `${left.length} routes are left. Drop until one remains, or ask Claude to pick.` : "Make this route your trip, or ask Claude for changes.";
}

/** Card names behind a points program, for showing next to it. */
export type CardPerks = Awaited<ReturnType<typeof cardPerks>>;
