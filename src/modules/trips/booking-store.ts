import "server-only";
import { and, eq, gte, or } from "drizzle-orm";
import { db } from "@/core/db/client";
import { listCreditCards, publishTrip } from "./api";
import { bookingReminders } from "./booking";
import { tripsItineraryItems as items, tripsTrips } from "./schema";

async function step(id: string) {
  const [row] = await db().select().from(items).where(eq(items.id, id));
  if (!row) throw new Error("That step is gone");
  return row;
}

type Details = { provider: string | null; confirmation: string | null; cost: number | null; freeCancelUntil: string | null };

/** The person booked it on the supplier's site and tells the app. */
export async function markBooked(id: string, input: Details & { paidWithAccountId: string | null }) {
  const row = await step(id);
  if (input.paidWithAccountId && !(await listCreditCards()).some((c) => c.accountId === input.paidWithAccountId)) throw new Error("Card not found");
  await db()
    .update(items)
    .set({ ...input, provider: input.provider ?? row.provider, cost: input.cost ?? row.cost, bookingStatus: row.bookingStatus === "confirmed" ? "confirmed" : "booked", updatedAt: new Date() })
    .where(eq(items.id, id));
  await publishTrip(row.tripId);
}

/** A refundable booking held in case the main one falls through. It has to be free to cancel. */
export async function addBackup(id: string, input: Omit<Details, "freeCancelUntil"> & { title: string; freeCancelUntil: string }) {
  const main = await step(id);
  if (main.backupForId) throw new Error("A backup can't have its own backup");
  const { tripId, destinationId, kind, startsAt, endsAt, timezone, endTimezone, allDay, location } = main;
  await db()
    .insert(items)
    .values({ tripId, destinationId, kind, startsAt, endsAt, timezone, endTimezone, allDay, location, ...input, bookingStatus: "booked", firmness: "optional", backupForId: id });
  await publishTrip(tripId);
}

/** The backup takes the main one's place. Cancelling the old one with the supplier is up to the person. */
export async function useBackup(id: string) {
  const backup = await step(id);
  if (!backup.backupForId) throw new Error("That isn't a backup");
  const main = await step(backup.backupForId);
  await db().transaction(async (tx) => {
    await tx.update(items).set({ bookingStatus: "cancelled", updatedAt: new Date() }).where(eq(items.id, main.id));
    // Any other backups now stand behind this one.
    await tx.update(items).set({ backupForId: id }).where(eq(items.backupForId, main.id));
    await tx.update(items).set({ backupForId: null, firmness: main.firmness, updatedAt: new Date() }).where(eq(items.id, id));
  });
  await publishTrip(main.tripId);
}

/** The person cancelled it on the supplier's site. */
export async function markCancelled(id: string) {
  const row = await step(id);
  await db().update(items).set({ bookingStatus: "cancelled", updatedAt: new Date() }).where(eq(items.id, id));
  await publishTrip(row.tripId);
}

/** Phone reminders for both members: free cancellation ending, and sales opening. */
export async function listTripReminders(today: string) {
  const rows = await db()
    .select({ step: items, slug: tripsTrips.slug })
    .from(items)
    .innerJoin(tripsTrips, eq(tripsTrips.id, items.tripId))
    .where(and(eq(tripsTrips.status, "planned"), eq(tripsTrips.archived, false), gte(tripsTrips.endDate, today), or(gte(items.freeCancelUntil, today), eq(items.bookingOpensOn, today))));
  return rows.flatMap(({ step, slug }) => bookingReminders([step], today).map((r) => ({ ...r, url: `/trips/${slug}/book` })));
}
