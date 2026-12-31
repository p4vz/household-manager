import "server-only";
import { and, asc, desc, eq, lt } from "drizzle-orm";
import { db } from "@/core/db/client";
import { householdTimeZone, zonedParts } from "@/core/time/zoned";
import { listTravelers } from "./api";
import { ageOn } from "./planner";
import { tripsFamilyTastes, tripsPastTrips, tripsTravelers, tripsTrips } from "./schema";
import { labelPeople, maskNames, NO_TASTES, type TasteNotes } from "./tastes";

/** What people like, together and apart, and how earlier trips went. */

const today = () => zonedParts(new Date(), householdTimeZone()).date;

export async function saveTastes(who: "family" | (string & {}), input: { likes: string | null; dislikes: string | null }) {
  if (who === "family") await db().insert(tripsFamilyTastes).values({ id: 1, ...input }).onConflictDoUpdate({ target: tripsFamilyTastes.id, set: input });
  else await db().update(tripsTravelers).set(input).where(eq(tripsTravelers.id, who));
}

export async function addPastTrip(input: { place: string; whenText: string | null; travelerIds: string[]; liked: string | null; disliked: string | null; tripId: string | null }) {
  await db().insert(tripsPastTrips).values({ ...input, createdAt: new Date() });
}

export async function deletePastTrip(id: string) {
  await db().delete(tripsPastTrips).where(eq(tripsPastTrips.id, id));
}

/** Everything the Tastes page shows. */
export async function tasteBook() {
  const [travelers, [family], past, ended] = await Promise.all([
    listTravelers(),
    db().select().from(tripsFamilyTastes),
    db().select().from(tripsPastTrips).orderBy(desc(tripsPastTrips.createdAt)),
    db().select().from(tripsTrips).where(and(eq(tripsTrips.status, "planned"), lt(tripsTrips.endDate, today()))).orderBy(desc(tripsTrips.endDate)).limit(10),
  ]);
  return { travelers, family: family ?? null, past, toReview: ended.filter((t) => !past.some((p) => p.tripId === t.id)) };
}

/**
 * The notes that count for these travellers, as the AI may hear them. Family
 * tastes count only when more than one person goes. Null: everyone.
 */
export async function tasteNotes(travelerIds: string[] | null): Promise<TasteNotes> {
  const [all, [family], past] = await Promise.all([listTravelers(), db().select().from(tripsFamilyTastes), db().select().from(tripsPastTrips).orderBy(asc(tripsPastTrips.createdAt))]);
  if (!all.length && !family && !past.length) return NO_TASTES;
  const on = today();
  const people = labelPeople(all.map((t) => ({ id: t.id, name: t.name, kind: t.kind, age: t.birthdate ? ageOn(t.birthdate, on) : null })));
  const label = new Map(people.map((p) => [p.id, p.label]));
  const clean = (s: string | null) => maskNames(s ?? "", people);
  const going = travelerIds ? all.filter((t) => travelerIds.includes(t.id)) : all;
  return {
    people: going.filter((t) => t.likes || t.dislikes).map((t) => ({ who: label.get(t.id)!, likes: clean(t.likes), dislikes: clean(t.dislikes) })),
    family: going.length !== 1 && (family?.likes || family?.dislikes) ? { likes: clean(family.likes), dislikes: clean(family.dislikes) } : null,
    pastTrips: past.slice(-20).map((p) => ({ place: clean(p.place), when: clean(p.whenText), who: p.travelerIds.flatMap((id) => label.get(id) ?? []), liked: clean(p.liked), disliked: clean(p.disliked) })),
  };
}

/** Names in what is being typed now, made safe the same way. */
export async function nameMask(): Promise<(s: string) => string> {
  const on = today();
  const people = labelPeople((await listTravelers()).map((t) => ({ id: t.id, name: t.name, kind: t.kind, age: t.birthdate ? ageOn(t.birthdate, on) : null })));
  return (s) => maskNames(s, people);
}
