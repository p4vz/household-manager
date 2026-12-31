import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/core/db/client";
import { financeAccounts, financeCardCatalog, financeCardProfiles, financeTransactions } from "@/core/db/schema";
import { freshDb } from "./helpers/db";

vi.mock("@/core/ai/run", () => ({ runStructured: vi.fn(), runWebResearch: vi.fn() }));
vi.mock("@/core/net/outbound", () => ({ outboundFetch: async () => new Response("{}", { status: 404 }) }));
const trips = await import("@/modules/trips/api");
const finance = await import("@/modules/finance/api");

const today = "2027-01-15";
const terms = (o: object = {}) => ({
  rewardType: "points", rewardCurrency: "Chase Ultimate Rewards", annualFee: 95, baseRate: 1, pointValueCents: 1.25,
  foreignTransactionFee: false, multipliers: [], rotating: null, signupOffer: null, credits: [], perks: [], ...o,
});
let db: Db;
let tripId: string;

beforeEach(async () => {
  db = await freshDb();
  await db.delete(financeCardCatalog);
  await db.insert(financeCardCatalog).values([
    { id: "held", issuer: "Chase", name: "Held", terms: terms() },
    { id: "new", issuer: "Chase", name: "New", terms: terms({ signupOffer: { bonus: 50_000, minSpend: 1500, windowMonths: 3, extras: null, endDate: null } }) },
  ]);
  const [mine, joint] = await db
    .insert(financeAccounts)
    .values([
      { bankName: "Private", displayName: "Pavel card", owner: "user1", kind: "credit", balance: 0 },
      { bankName: "Joint", displayName: "Joint card", owner: "joint", kind: "credit", balance: 0 },
    ])
    .returning();
  await db.insert(financeCardProfiles).values([mine, joint].map((a) => ({ accountId: a.id, centsPerUnit: 1.25, catalogProductId: "held" })));
  await db.insert(financeTransactions).values(
    [mine, joint].flatMap((a) =>
      ["2026-11-10", "2026-12-10"].map((postedDate) => ({ accountId: a.id, source: "csv" as const, externalId: a.id + postedDate, postedDate, amount: -1000, description: "Shop", merchant: "Shop", category: "Shopping" })),
    ),
  );
  ({ id: tripId } = await trips.createTrip({ name: "Alps", places: ["Zurich"], startDate: "2027-09-01", endDate: "2027-09-08", tripType: "explore" } as never));
});

describe("trip points", () => {
  it("measures points a month from real charges, per member's own view", async () => {
    const pavel = await finance.pointsOutlook("user1", today);
    expect(pavel.pace.map((p) => [p.card, p.perMonth]).sort()).toEqual([["Joint card", 1000], ["Pavel card", 1000]]);
    expect(pavel.monthlySpend).toBe(2000);
    const raisa = await finance.pointsOutlook("user2", today);
    expect(raisa.pace.map((p) => p.card)).toEqual(["Joint card"]);
    expect(raisa.monthlySpend).toBe(1000);
  });

  it("tracks a target from balance to gap to offer", async () => {
    await trips.savePointsBalance({ program: "chase", holder: "user1", balance: 10 }, today);
    await trips.savePointsBalance({ program: "chase", holder: "user1", balance: 80_000 }, today);
    await trips.addPointsGoal(tripId, { program: "united", needed: 200_000, label: "four round trips", bookBy: "2027-07-01" });
    const { goals, balances } = await trips.tripPoints("user1", tripId, today);
    expect(balances).toHaveLength(1);
    expect(goals[0].progress.have).toBe(80_000);
    expect(goals[0].progress.earning).toBeGreaterThan(10_000);
    expect(goals[0].progress.offers.map((o) => o.card)).toEqual(["Chase New"]);

    await trips.savePointsBalance({ program: "chase", holder: "user1", balance: null }, today);
    await trips.deletePointsGoal(goals[0].id);
    expect(await trips.tripPoints("user1", tripId, today)).toMatchObject({ goals: [], balances: [] });
  });

  it("refuses a booking date after the trip starts", async () => {
    await expect(trips.addPointsGoal(tripId, { program: "united", needed: 1, label: null, bookBy: "2027-10-01" })).rejects.toThrow("before the trip");
  });
});
