import "server-only";
import { and, asc, desc, eq, gte, isNotNull, isNull, lt, or } from "drizzle-orm";
import { getApiKey } from "@/core/ai/keys";
import { db } from "@/core/db/client";
import { searchesLeft, serpSearch } from "@/core/net/serpapi";
import { householdTimeZone, zonedParts } from "@/core/time/zoned";
import { DEAL_TEXT, checkEvery, dealReason, isDue, isNewDeal, readQuote, searchParams, startsOn, type PriceQuery } from "./prices";
import { tripsPriceChecks, tripsPriceWatches, tripsTrips } from "./schema";

/** Never spend the last of the month's searches on background checks. */
const KEEP_BACK = 10;
/** Each search can take a minute; the rest wait for the next hour. */
const PER_RUN = 8;

const todayHere = (now: Date) => zonedParts(now, householdTimeZone()).date;

export async function pricesReady(): Promise<boolean> {
  return Boolean(await getApiKey("serpapi"));
}

export async function addPriceWatch(tripId: string, input: { query: PriceQuery; target: number | null }): Promise<string> {
  if (startsOn(input.query) <= todayHere(new Date())) throw new Error("Choose dates in the future");
  const [w] = await db().insert(tripsPriceWatches).values({ tripId, query: input.query, target: input.target, startsOn: startsOn(input.query) }).returning({ id: tripsPriceWatches.id });
  return w.id;
}

export async function setPriceTarget(id: string, target: number | null) {
  // A new number starts fresh, so a price already under it is announced.
  await db().update(tripsPriceWatches).set({ target, dealPrice: null, dealOn: null, dealReason: null }).where(eq(tripsPriceWatches.id, id));
}

export async function deletePriceWatch(id: string) {
  await db().delete(tripsPriceWatches).where(eq(tripsPriceWatches.id, id));
}

/** Watches of trips that are on and dates still ahead. */
async function activeWatches(today: string) {
  const rows = await db()
    .select({ watch: tripsPriceWatches })
    .from(tripsPriceWatches)
    .innerJoin(tripsTrips, eq(tripsTrips.id, tripsPriceWatches.tripId))
    .where(and(gte(tripsPriceWatches.startsOn, today), eq(tripsTrips.status, "planned"), eq(tripsTrips.archived, false)))
    .orderBy(asc(tripsPriceWatches.lastTriedOn), asc(tripsPriceWatches.createdAt));
  return rows.map((r) => r.watch);
}

/** Looks the price up and records it. One check a day per watch, unless forced. */
export async function checkPrice(id: string, now = new Date(), force = false): Promise<"ok" | "failed" | "skipped"> {
  const today = todayHere(now);
  // Claimed first, so overlapping runs don't pay for the same search.
  const [w] = await db()
    .update(tripsPriceWatches)
    .set({ lastTriedOn: today })
    .where(and(eq(tripsPriceWatches.id, id), force ? undefined : or(isNull(tripsPriceWatches.lastTriedOn), lt(tripsPriceWatches.lastTriedOn, today))))
    .returning();
  if (!w) return "skipped";
  const answer = await serpSearch(searchParams(w.query));
  const quote = "error" in answer ? answer.error : readQuote(w.query, answer.body);
  if (typeof quote === "string") {
    await db().update(tripsPriceWatches).set({ lastError: quote }).where(eq(tripsPriceWatches.id, id));
    return "failed";
  }
  const earlier = await db().select({ price: tripsPriceChecks.price }).from(tripsPriceChecks).where(and(eq(tripsPriceChecks.watchId, id), lt(tripsPriceChecks.checkedOn, today)));
  const { url, ...check } = quote;
  await db()
    .insert(tripsPriceChecks)
    .values({ watchId: id, checkedOn: today, ...check })
    .onConflictDoUpdate({ target: [tripsPriceChecks.watchId, tripsPriceChecks.checkedOn], set: check });
  const reason = dealReason(quote, w.target, earlier.map((e) => e.price));
  const last = w.dealPrice != null && w.dealOn ? { price: w.dealPrice, on: w.dealOn } : null;
  await db()
    .update(tripsPriceWatches)
    .set({ url, lastError: null, ...(reason && isNewDeal(quote.price, last, today) ? { dealPrice: quote.price, dealOn: today, dealReason: reason } : {}) })
    .where(eq(tripsPriceWatches.id, id));
  return "ok";
}

/** Called hourly with the notifications job. Spreads checks so they fit the free allowance. */
export async function runPriceChecks(now = new Date()) {
  const today = todayHere(now);
  if (!(await pricesReady())) return { status: "skipped" as const, reason: "No SerpApi key" };
  const watches = await activeWatches(today);
  const due = watches.filter((w) => isDue(w, watches.length, today)).slice(0, PER_RUN);
  if (due.length === 0) return { status: "ok" as const, checked: 0, failed: 0 };
  const { left } = await searchesLeft();
  if (left == null) return { status: "skipped" as const, reason: "Couldn't read the search allowance" };
  let checked = 0;
  let failed = 0;
  for (const w of due.slice(0, Math.max(0, left - KEEP_BACK))) {
    const r = await checkPrice(w.id, now);
    if (r === "ok") checked++;
    if (r === "failed") failed++;
  }
  return { status: "ok" as const, checked, failed };
}

export function watchTitle(q: PriceQuery): string {
  return q.kind === "flight" ? `${q.from.join("/")} to ${q.to.join("/")}` : q.hotel;
}

export async function tripPrices(tripId: string, today: string) {
  const [watches, checks, active] = await Promise.all([
    db().select().from(tripsPriceWatches).where(eq(tripsPriceWatches.tripId, tripId)).orderBy(asc(tripsPriceWatches.createdAt)),
    db()
      .select({ check: tripsPriceChecks })
      .from(tripsPriceChecks)
      .innerJoin(tripsPriceWatches, eq(tripsPriceWatches.id, tripsPriceChecks.watchId))
      .where(eq(tripsPriceWatches.tripId, tripId))
      .orderBy(desc(tripsPriceChecks.checkedOn)),
    activeWatches(today),
  ]);
  return {
    every: checkEvery(active.length),
    watches: watches.map((w) => {
      const mine = checks.filter((c) => c.check.watchId === w.id).map((c) => c.check);
      const latest = mine[0] ?? null;
      return {
        ...w,
        title: watchTitle(w.query),
        past: w.startsOn < today,
        latest,
        checks: mine.length,
        lowest: mine.length ? mine.reduce((a, b) => (b.price < a.price ? b : a)) : null,
        deal: latest ? dealReason(latest, w.target, mine.slice(1).map((c) => c.price)) : null,
      };
    }),
  };
}

/** Fresh deals for phone notifications: found today or yesterday, dates still ahead. */
export async function listDeals(today: string) {
  const since = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  const rows = await db()
    .select({ watch: tripsPriceWatches, slug: tripsTrips.slug })
    .from(tripsPriceWatches)
    .innerJoin(tripsTrips, eq(tripsTrips.id, tripsPriceWatches.tripId))
    .where(and(isNotNull(tripsPriceWatches.dealOn), gte(tripsPriceWatches.dealOn, since), gte(tripsPriceWatches.startsOn, today), eq(tripsTrips.status, "planned"), eq(tripsTrips.archived, false)));
  return rows.map(({ watch: w, slug }) => ({
    key: `deals:${w.id}:${w.dealOn}:${w.dealPrice}`,
    line: `${watchTitle(w.query)} is $${w.dealPrice!.toLocaleString("en-US")}, ${DEAL_TEXT[w.dealReason!]}`,
    url: `/trips/${slug}/prices`,
  }));
}
