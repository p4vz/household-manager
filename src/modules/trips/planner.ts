import "server-only";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/core/db/client";
import { suggestOpenTime } from "./ai-plan";
import { getTrip, listItinerary, listTravelers, publishTrip } from "./api";
import { bookingOrder, nextDecision, planIssues } from "./planning";
import {
  tripsDestinations,
  tripsItineraryItems,
  tripsOpenSlots,
  tripsSlotOptions,
  tripsTravelers,
  tripsTrips,
  type DayPart,
  type Firmness,
  type PartyProfile,
} from "./schema";
import { withoutBackups } from "./card-plan";
import { tasteNotes } from "./tastes-store";

/**
 * A trip's plan once its route is chosen (see funnel.ts for how it gets
 * there): key points, and open time around them with options to pick from.
 */

/** An attempt older than this was cut off (a restart, a hung call) and can be tried again. */
const STALE_MS = 16 * 60_000;
export function isStale(startedAt: Date | null, now = new Date()): boolean {
  return !startedAt || now.getTime() - startedAt.getTime() > STALE_MS;
}

export function ageOn(birthdate: string, on: string): number {
  const [by, bm, bd] = birthdate.split("-").map(Number);
  const [y, m, d] = on.split("-").map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

/** Travellers as "adult" and "child, age 7". No names leave this function. */
export async function partyOf(travelerIds: string[] | null, on: string): Promise<PartyProfile> {
  const all = await listTravelers();
  const going = travelerIds ? all.filter((t) => travelerIds.includes(t.id)) : all;
  return {
    travelers: going.map((t) => (t.kind === "adult" ? "adult" : t.birthdate ? `child, age ${ageOn(t.birthdate, on)}` : "child")),
    glutenFree: going.some((t) => t.celiac || t.glutenFree),
  };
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
  const tastes = await tasteNotes(trip.planning?.travelerIds ?? null);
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
        tastes,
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
  const order = bookingOrder(steps, today);
  return {
    trip,
    steps: main.filter((s) => s.bookingStatus !== "cancelled" && s.kind !== "note"),
    backups: steps.filter((s) => s.bookingStatus !== "cancelled" && !main.includes(s)),
    slots,
    travelers,
    issues: planIssues({ startDate: trip.startDate, endDate: trip.endDate, pace: trip.planning?.pace ?? null, steps: main, places: trip.destinations, slots, travelers }),
    order,
    decision: nextDecision(main, order),
  };
}
