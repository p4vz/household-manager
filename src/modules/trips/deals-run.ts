import "server-only";
import { and, asc, eq, gte } from "drizzle-orm";
import { db } from "@/core/db/client";
import { searchesLeft } from "@/core/net/serpapi";
import { householdTimeZone, zonedParts } from "@/core/time/zoned";
import { partyFor } from "./api";
import { dealStage, wantedWatches, watchKey, type AutoStep } from "./auto";
import { withoutBackups } from "./card-plan";
import { lookForFares, watchedPlans } from "./fares-store";
import { isDue, startsOn } from "./prices";
import { KEEP_BACK, activeWatches, checkPrice, pricesReady, runPriceChecks } from "./prices-store";
import { canPriceUnasked, partyCounts } from "./quotes-store";
import { tripsDestinations, tripsItineraryItems, tripsPriceWatches as watches, tripsTrips } from "./schema";
import { localDay } from "./ui/format";

/**
 * The hourly deal run: fares for plans that aren't trips yet, then whatever
 * each trip still has to book, in order. All of it shares SerpApi's free
 * searches; the more there is to watch, the more days between looks.
 */

const today = (now: Date) => zonedParts(now, householdTimeZone()).date;

/** Where a trip is in the order flights, stays, cars and trains. */
export async function tripDealSteps(tripId: string): Promise<AutoStep[]> {
  const items = await db().select().from(tripsItineraryItems).where(eq(tripsItineraryItems.tripId, tripId));
  return withoutBackups(items).map((i) => ({
    id: i.id,
    kind: i.kind,
    title: i.title,
    from: localDay(i.startsAt, i.timezone),
    to: i.endsAt ? localDay(i.endsAt, i.endTimezone ?? i.timezone) : null,
    bookingStatus: i.bookingStatus,
    destinationId: i.destinationId,
  }));
}

export async function tripDealStage(tripId: string) {
  return dealStage(await tripDealSteps(tripId));
}

/** Makes the app's own watches match what the trip still needs. History is kept. */
export async function syncTripWatches(tripId: string, on = today(new Date())): Promise<void> {
  const [trip] = await db().select().from(tripsTrips).where(eq(tripsTrips.id, tripId));
  if (!trip) return;
  const [steps, places, party, all] = await Promise.all([
    tripDealSteps(tripId),
    db().select().from(tripsDestinations).where(eq(tripsDestinations.tripId, tripId)).orderBy(asc(tripsDestinations.sortOrder)),
    trip.planning ? partyCounts(trip.planning.party.travelers) : partyFor(trip.startDate),
    db().select().from(watches).where(eq(watches.tripId, tripId)),
  ]);
  const wanted = trip.watchDeals && trip.status === "planned" && !trip.archived ? wantedWatches(steps, places, trip.planning?.fly, party, trip.endDate, on) : [];
  const keys = new Set(wanted.map((w) => watchKey(w.query)));
  for (const w of all.filter((x) => x.auto && x.status !== "stopped")) {
    const status = keys.has(watchKey(w.query)) ? "on" : "done";
    if (status !== w.status) await db().update(watches).set({ status }).where(eq(watches.id, w.id));
  }
  // One they already watch by hand, or said no to, isn't added again.
  const fresh = wanted.filter((w) => !all.some((x) => watchKey(x.query) === watchKey(w.query)));
  if (fresh.length) await db().insert(watches).values(fresh.map((w) => ({ tripId, ...w, auto: true, startsOn: startsOn(w.query) })));
}

export async function setTripWatching(tripId: string, watchDeals: boolean) {
  await db().update(tripsTrips).set({ watchDeals }).where(eq(tripsTrips.id, tripId));
  await syncTripWatches(tripId);
}

/** After something was booked or a trip was made: moves on to what is next, and looks it up now if searches allow. */
export async function startTripDeals(tripId: string, now = new Date()): Promise<void> {
  try {
    await syncTripWatches(tripId, today(now));
    if (!(await canPriceUnasked())) return;
    const fresh = (await activeWatches(today(now))).filter((w) => w.tripId === tripId && w.auto && !w.lastTriedOn).slice(0, 6);
    for (const w of fresh) await checkPrice(w.id, now);
  } catch (err) {
    console.error(`[trips] looking up what is next failed: ${err instanceof Error ? err.message : err}`);
  }
}

/** The same, from the step that changed. */
export async function followStep(itemId: string): Promise<void> {
  const [item] = await db().select({ tripId: tripsItineraryItems.tripId }).from(tripsItineraryItems).where(eq(tripsItineraryItems.id, itemId));
  if (item) await startTripDeals(item.tripId);
}

/** Called hourly with the notifications job. */
export async function runDealChecks(now = new Date()) {
  if (!(await pricesReady())) return { status: "skipped" as const, reason: "No SerpApi key" };
  const on = today(now);
  const trips = await db().select({ id: tripsTrips.id }).from(tripsTrips).where(and(eq(tripsTrips.status, "planned"), eq(tripsTrips.archived, false), gte(tripsTrips.startDate, on)));
  for (const t of trips) await syncTripWatches(t.id, on);

  const [plans, watching] = [await watchedPlans(), await activeWatches(on)];
  const planSearches = plans.reduce((n, p) => n + p.cost, 0);
  // Cars take two searches a look, everything else one.
  const extra = watching.filter((w) => w.query.kind === "car").length;
  // One plan an hour: a look can take a few minutes.
  const plan = plans.find((p) => isDue(p, planSearches + watching.length + extra, on));
  let fares: "ok" | "failed" | "skipped" | "none" = "none";
  if (plan) {
    const { left } = await searchesLeft();
    if (left != null && left - KEEP_BACK >= plan.cost) fares = await lookForFares(plan.id, now);
  }
  return { ...(await runPriceChecks(now, planSearches + extra)), fares };
}
