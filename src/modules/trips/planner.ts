import "server-only";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/core/db/client";
import { addDays, householdTimeZone } from "@/core/time/zoned";
import { suggestOpenTime, proposeRoutes, researchTrip } from "./ai-plan";
import { archiveTrip, cancelTrip, createTripWithStops, getTrip, listItinerary, listTravelers, publishTrip } from "./api";
import { bookingOrder, checkRoutes, fitsWindow, latestStart, noonOn, planIssues, routeSlots, routeSteps, routeStops, type PlanBrief } from "./planning";
import {
  tripsDestinations,
  tripsItineraryItems,
  tripsOpenSlots,
  tripsPlanRequests,
  tripsSlotOptions,
  tripsTravelers,
  tripsTrips,
  type DayPart,
  type Firmness,
  type PartyProfile,
  type TripPlanning,
} from "./schema";
import { withoutBackups } from "./card-plan";

/**
 * Planning a trip: a request becomes up to three routes, the chosen route
 * becomes a trip with key points, and the time around them stays open with
 * options to pick from.
 */

/** An attempt older than this was cut off (a restart, a hung call) and can be tried again. */
const STALE_MS = 12 * 60_000;
export function isStale(startedAt: Date | null, now = new Date()): boolean {
  return !startedAt || now.getTime() - startedAt.getTime() > STALE_MS;
}

function ageOn(birthdate: string, on: string): number {
  const [by, bm, bd] = birthdate.split("-").map(Number);
  const [y, m, d] = on.split("-").map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

/** Travellers as "adult" and "child, age 7". No names leave this function. */
async function partyOf(travelerIds: string[] | null, on: string): Promise<PartyProfile> {
  const all = await listTravelers();
  const going = travelerIds ? all.filter((t) => travelerIds.includes(t.id)) : all;
  return {
    travelers: going.map((t) => (t.kind === "adult" ? "adult" : t.birthdate ? `child, age ${ageOn(t.birthdate, on)}` : "child")),
    glutenFree: going.some((t) => t.celiac || t.glutenFree),
  };
}

// ---------------------------------------------------------------------------
// Requests and routes
// ---------------------------------------------------------------------------

export type PlanInput = Omit<PlanBrief, "party"> & {
  /** Who is going, from the travellers list. */
  travelerIds: string[];
  /** Used only while the travellers list is empty. */
  adults: number;
  childAges: number[];
};

export async function startPlan({ travelerIds, adults, childAges, ...input }: PlanInput): Promise<string> {
  if (!fitsWindow(input)) throw new Error("The dates are closer together than the number of nights");
  // Nobody on file means nobody's diet is on file either, so assume the coeliac diet applies.
  const party: PartyProfile = travelerIds.length
    ? await partyOf(travelerIds, input.earliest)
    : { travelers: [...Array<string>(adults).fill("adult"), ...childAges.map((a) => `child, age ${a}`)], glutenFree: true };
  if (party.travelers.length === 0) throw new Error("Choose who is going");
  const [row] = await db().insert(tripsPlanRequests).values({ brief: { ...input, party }, startedAt: new Date() }).returning({ id: tripsPlanRequests.id });
  return row.id;
}

/** Does the slow part. Run after the response is sent; the page checks back for the result. */
export async function runPlan(id: string): Promise<void> {
  const request = await getPlanRequest(id);
  if (!request || request.status !== "working") return;
  const save = (set: Partial<typeof tripsPlanRequests.$inferInsert>) =>
    db()
      .update(tripsPlanRequests)
      .set(set)
      .where(and(eq(tripsPlanRequests.id, id), eq(tripsPlanRequests.status, "working"), eq(tripsPlanRequests.startedAt, request.startedAt)));
  // A second look that fails keeps the routes already there.
  const fail = (error: string) => save({ status: request.routes.length ? "ready" : "failed", error });
  try {
    const { facts, sources } = await researchTrip(request.brief);
    const answer = await proposeRoutes(request.brief, facts);
    const routes = checkRoutes(answer.routes, request.brief.nights);
    if (routes.length === 0) await fail("No route came back that fits those dates. Try again, or change the request.");
    else await save({ status: "ready", routes, sources, error: null });
  } catch (err) {
    console.error(`[trips] planning failed: ${err instanceof Error ? err.message : err}`);
    await fail("Claude couldn't finish planning. Try again in a minute, or check the AI connection in Settings.");
  }
}

export async function getPlanRequest(id: string) {
  const [row] = await db().select().from(tripsPlanRequests).where(eq(tripsPlanRequests.id, id));
  return row ?? null;
}

/** Requests not turned into a trip yet, newest first. */
export async function listPlanRequests() {
  return db().select().from(tripsPlanRequests).where(ne(tripsPlanRequests.status, "used")).orderBy(desc(tripsPlanRequests.createdAt)).limit(5);
}

export async function retryPlan(id: string): Promise<boolean> {
  const request = await getPlanRequest(id);
  if (!request) throw new Error("Request not found");
  if (request.status === "used" || (request.status === "working" && !isStale(request.startedAt))) return false;
  await db().update(tripsPlanRequests).set({ status: "working", startedAt: new Date(), error: null }).where(eq(tripsPlanRequests.id, id));
  return true;
}

export async function deletePlan(id: string) {
  await db().delete(tripsPlanRequests).where(eq(tripsPlanRequests.id, id));
}

/** Turns one proposed route into a trip: places, key points, stays and open time. */
export async function chooseRoute(requestId: string, index: number, startDate: string): Promise<{ id: string; slug: string }> {
  const request = await getPlanRequest(requestId);
  const route = request?.routes[index];
  if (!request || !route) throw new Error("Route not found");
  const { brief } = request;
  if (startDate < brief.earliest || startDate > latestStart(brief)) throw new Error("Pick a leaving date inside the dates you gave");
  // Claim it first, so a double tap makes one trip.
  const claimed = await db()
    .update(tripsPlanRequests)
    .set({ status: "used" })
    .where(and(eq(tripsPlanRequests.id, requestId), eq(tripsPlanRequests.status, "ready")))
    .returning({ id: tripsPlanRequests.id });
  if (!claimed.length) throw new Error("This plan was already used");

  let made: string | null = null;
  try {
    const stops = routeStops(route, startDate);
    const planning: TripPlanning = { pace: brief.pace, split: brief.split, mustDos: brief.mustDos, avoid: brief.avoid, party: brief.party };
    const trip = await createTripWithStops({
      name: route.title.slice(0, 120),
      startDate,
      endDate: addDays(startDate, brief.nights),
      budget: brief.budget,
      notes: route.summary,
      planning,
      stops,
    });
    made = trip.id;
    const zone = (i: number | null) => (i == null ? null : (trip.stops[i]?.timezone ?? null));
    const steps = routeSteps(route, startDate);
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
            cost: s.cost,
            notes: s.notes || null,
          };
        }),
      );
      if (slots.length) {
        await tx.insert(tripsOpenSlots).values(slots.map((s) => ({ tripId: trip.id, destinationId: trip.stops[s.stop].id, onDate: s.date, part: s.part })));
      }
      await tx.update(tripsPlanRequests).set({ tripId: trip.id }).where(eq(tripsPlanRequests.id, requestId));
    });
    await publishTrip(trip.id);
    return { id: trip.id, slug: trip.slug };
  } catch (err) {
    if (made) {
      await cancelTrip(made);
      await archiveTrip(made);
    }
    await db().update(tripsPlanRequests).set({ status: "ready" }).where(eq(tripsPlanRequests.id, requestId));
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Open time
// ---------------------------------------------------------------------------

export async function openTime(tripId: string) {
  const slots = await db().select().from(tripsOpenSlots).where(eq(tripsOpenSlots.tripId, tripId)).orderBy(asc(tripsOpenSlots.onDate), asc(tripsOpenSlots.createdAt));
  const options = slots.length
    ? await db().select().from(tripsSlotOptions).where(inArray(tripsSlotOptions.slotId, slots.map((s) => s.id))).orderBy(asc(tripsSlotOptions.createdAt), asc(tripsSlotOptions.id))
    : [];
  const order: Record<DayPart, number> = { morning: 0, day: 1, afternoon: 2, evening: 3 };
  return slots
    .map((s) => ({ ...s, options: options.filter((o) => o.slotId === s.id) }))
    .sort((a, b) => a.onDate.localeCompare(b.onDate) || order[a.part] - order[b.part]);
}

/**
 * Marks open time as waiting for ideas and returns what was claimed.
 * Without `slotId` it takes every stretch that has none yet.
 */
export async function claimIdeas(tripId: string, slotId: string | null = null): Promise<string[]> {
  const now = new Date();
  const free = (await openTime(tripId)).filter(
    (s) => (slotId ? s.id === slotId : s.ideasStatus !== "ready") && (s.ideasStatus !== "working" || isStale(s.ideasStartedAt, now)),
  );
  if (free.length) {
    await db().update(tripsOpenSlots).set({ ideasStatus: "working", ideasStartedAt: now }).where(inArray(tripsOpenSlots.id, free.map((s) => s.id)));
  }
  return free.map((s) => s.id);
}

/** Asks for ideas one place at a time, so a long trip fills in as it goes. Run after the response. */
export async function fillIdeas(tripId: string, slotIds: string[]): Promise<void> {
  if (!slotIds.length) return;
  const [trip] = await db().select().from(tripsTrips).where(eq(tripsTrips.id, tripId));
  if (!trip) return;
  const [places, steps, all] = await Promise.all([
    db().select().from(tripsDestinations).where(eq(tripsDestinations.tripId, tripId)).orderBy(asc(tripsDestinations.sortOrder)),
    listItinerary(tripId),
    openTime(tripId),
  ]);
  const party = trip.planning?.party ?? (await partyOf(null, trip.startDate));
  const planned = [...steps.filter((s) => s.kind === "activity").map((s) => s.title), ...all.flatMap((s) => s.options.map((o) => o.title))];
  const wanted = all.filter((s) => slotIds.includes(s.id));
  const mark = (ids: string[], ideasStatus: "ready" | "failed") =>
    db().update(tripsOpenSlots).set({ ideasStatus }).where(inArray(tripsOpenSlots.id, ids));

  for (const placeId of new Set(wanted.map((s) => s.destinationId))) {
    const here = wanted.filter((s) => s.destinationId === placeId);
    const ids = here.map((s) => s.id);
    const place = places.find((p) => p.id === placeId);
    try {
      const ideas = await suggestOpenTime({
        place: place?.name ?? trip.destination,
        country: place?.country ?? null,
        slots: here.map((s, i) => ({ slot: i + 1, onDate: s.onDate, part: s.part })),
        alreadyPlanned: planned,
        pace: trip.planning?.pace ?? null,
        split: trip.planning?.split ?? "together",
        mustDos: trip.planning?.mustDos ?? null,
        avoid: trip.planning?.avoid ?? null,
        party,
      });
      const rows = here.flatMap((s, i) =>
        ideas
          .filter((x) => x.slot === i + 1 && x.title.trim())
          .slice(0, 4)
          .map((x) => ({
            slotId: s.id,
            title: x.title.slice(0, 200),
            description: x.description || null,
            mood: x.mood,
            suits: x.suits,
            hours: x.hours > 0 ? x.hours : null,
            cost: x.cost != null && x.cost > 0 ? Math.round(x.cost) : null,
            bookAhead: x.bookAhead,
            source: "claude" as const,
          })),
      );
      if (rows.length) await db().insert(tripsSlotOptions).values(rows);
      planned.push(...rows.map((r) => r.title));
      const got = new Set(rows.map((r) => r.slotId));
      const [ready, failed] = [ids.filter((x) => got.has(x)), ids.filter((x) => !got.has(x))];
      if (ready.length) await mark(ready, "ready");
      if (failed.length) await mark(failed, "failed");
    } catch (err) {
      console.error(`[trips] ideas failed: ${err instanceof Error ? err.message : err}`);
      await mark(ids, "failed");
    }
  }
}

async function slotOf(id: string) {
  const [slot] = await db().select().from(tripsOpenSlots).where(eq(tripsOpenSlots.id, id));
  if (!slot) throw new Error("That open time is gone");
  return slot;
}

export async function addOpenTime(tripId: string, input: { onDate: string; part: DayPart }) {
  const [trip] = await db().select().from(tripsTrips).where(eq(tripsTrips.id, tripId));
  if (!trip) throw new Error("Trip not found");
  if (input.onDate < trip.startDate || input.onDate > trip.endDate) throw new Error("That day is outside the trip");
  const places = await db().select().from(tripsDestinations).where(eq(tripsDestinations.tripId, tripId)).orderBy(desc(tripsDestinations.sortOrder));
  const here = places.find((p) => p.arriveOn && p.departOn && p.arriveOn <= input.onDate && input.onDate <= p.departOn) ?? places.at(-1);
  await db().insert(tripsOpenSlots).values({ tripId, destinationId: here?.id ?? null, ...input });
}

export async function deleteOpenTime(slotId: string) {
  await db().delete(tripsOpenSlots).where(eq(tripsOpenSlots.id, slotId));
}

export async function addOption(slotId: string, input: { title: string; description: string | null; cost: number | null }) {
  await slotOf(slotId);
  await db().insert(tripsSlotOptions).values({ slotId, ...input });
}

export async function deleteOption(optionId: string) {
  await db().delete(tripsSlotOptions).where(eq(tripsSlotOptions.id, optionId));
}

/**
 * Picks an option for everyone or for one of two groups, or clears it.
 * A pick for everyone replaces both groups' picks, and the other way round.
 */
export async function pickOption(optionId: string, pickedFor: "all" | "one" | "two" | null) {
  const [option] = await db().select().from(tripsSlotOptions).where(eq(tripsSlotOptions.id, optionId));
  if (!option) throw new Error("That option is gone");
  await db().transaction(async (tx) => {
    if (pickedFor) {
      await tx
        .update(tripsSlotOptions)
        .set({ pickedFor: null })
        .where(and(eq(tripsSlotOptions.slotId, option.slotId), inArray(tripsSlotOptions.pickedFor, pickedFor === "all" ? ["all", "one", "two"] : ["all", pickedFor])));
    }
    await tx.update(tripsSlotOptions).set({ pickedFor }).where(eq(tripsSlotOptions.id, optionId));
  });
}

export async function setGroups(slotId: string, input: { groupOne: string[]; meetUp: string | null }) {
  await slotOf(slotId);
  const known = input.groupOne.length ? await db().select({ id: tripsTravelers.id }).from(tripsTravelers).where(inArray(tripsTravelers.id, input.groupOne)) : [];
  await db().update(tripsOpenSlots).set({ groupOne: known.map((t) => t.id), meetUp: input.meetUp }).where(eq(tripsOpenSlots.id, slotId));
}

// ---------------------------------------------------------------------------
// Key points
// ---------------------------------------------------------------------------

/** How firmly a step is held, its free-cancellation date, and its day. Times of day are kept when it moves. */
export async function updateKeyPoint(id: string, input: { firmness: Firmness; freeCancelUntil: string | null; moveDays: number }) {
  const [item] = await db().select().from(tripsItineraryItems).where(eq(tripsItineraryItems.id, id));
  if (!item) throw new Error("Itinerary step not found");
  const { moveDays, ...set } = input;
  const shift = (d: Date | null) => (d ? new Date(d.getTime() + moveDays * 86_400_000) : null);
  await db()
    .update(tripsItineraryItems)
    .set({ ...set, ...(moveDays ? { startsAt: shift(item.startsAt)!, endsAt: shift(item.endsAt) } : {}), updatedAt: new Date() })
    .where(eq(tripsItineraryItems.id, id));
  if (moveDays) await publishTrip(item.tripId);
}

/** Everything the Plan tab shows. */
export async function tripPlan(slug: string, today: string) {
  const trip = await getTrip(slug);
  if (!trip) return null;
  const [steps, slots, travelers] = await Promise.all([listItinerary(trip.id), openTime(trip.id), listTravelers()]);
  // Backups are not part of the plan until they replace what they stand in for.
  const main = withoutBackups(steps);
  return {
    trip,
    steps: main.filter((s) => s.bookingStatus !== "cancelled" && s.kind !== "note"),
    backups: steps.filter((s) => s.bookingStatus !== "cancelled" && !main.includes(s)),
    slots,
    travelers,
    issues: planIssues({ startDate: trip.startDate, endDate: trip.endDate, pace: trip.planning?.pace ?? null, steps: main, places: trip.destinations, slots, travelers }),
    order: bookingOrder(steps, today),
  };
}
