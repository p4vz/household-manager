import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/core/db/client";
import { pointsOutlook, type Viewer } from "@/modules/finance/api";
import { goalProgress, programOfCurrency, type CardOffer, type EarningPace, type OpenBonus, type ProgramId } from "./points";
import { tripsPointsBalances, tripsPointsGoals, tripsTrips } from "./schema";

/**
 * Points balances (typed in: the bank sync does not carry them) and each
 * trip's points targets. Balances are shared by the household and never
 * leave the app. Earning pace comes from finance and follows its privacy
 * rule: each member sees it for joint cards and their own.
 */

export async function listPointsBalances() {
  return db().select().from(tripsPointsBalances).orderBy(asc(tripsPointsBalances.program), asc(tripsPointsBalances.holder));
}

/** Sets a balance as of a day. Null removes it. */
export async function savePointsBalance(input: { program: ProgramId; holder: "user1" | "user2"; balance: number | null }, today: string) {
  const { program, holder, balance } = input;
  if (balance == null) {
    await db().delete(tripsPointsBalances).where(and(eq(tripsPointsBalances.program, program), eq(tripsPointsBalances.holder, holder)));
    return;
  }
  await db()
    .insert(tripsPointsBalances)
    .values({ program, holder, balance, asOf: today })
    .onConflictDoUpdate({ target: [tripsPointsBalances.program, tripsPointsBalances.holder], set: { balance, asOf: today } });
}

export async function addPointsGoal(tripId: string, input: { program: ProgramId; needed: number; label: string | null; bookBy: string }) {
  const [trip] = await db().select({ startDate: tripsTrips.startDate }).from(tripsTrips).where(eq(tripsTrips.id, tripId));
  if (!trip) throw new Error("Trip not found");
  if (input.bookBy > trip.startDate) throw new Error("Book by a day before the trip starts");
  await db().insert(tripsPointsGoals).values({ tripId, ...input });
}

export async function deletePointsGoal(id: string) {
  await db().delete(tripsPointsGoals).where(eq(tripsPointsGoals.id, id));
}

export async function tripPoints(viewer: Viewer, tripId: string, today: string) {
  const [goals, balances, outlook] = await Promise.all([
    db().select().from(tripsPointsGoals).where(eq(tripsPointsGoals.tripId, tripId)).orderBy(asc(tripsPointsGoals.createdAt)),
    listPointsBalances(),
    pointsOutlook(viewer, today),
  ]);
  /** Keeps what belongs to a program trips knows; cash back and store points fall away. */
  const known = <T extends { currency: string | null }>(rows: T[]) =>
    rows.flatMap(({ currency, ...r }) => {
      const program = programOfCurrency(currency);
      return program ? [{ ...r, program }] : [];
    });
  const pace: EarningPace[] = known(outlook.pace);
  const bonuses: OpenBonus[] = known(outlook.bonuses);
  const offers: CardOffer[] = known(outlook.offers);
  return {
    balances,
    monthlySpend: outlook.monthlySpend,
    goals: goals.map((g) => ({
      ...g,
      progress: goalProgress({ program: g.program, needed: g.needed, bookBy: g.bookBy, today, balances, pace, bonuses, offers, monthlySpend: outlook.monthlySpend }),
    })),
  };
}
