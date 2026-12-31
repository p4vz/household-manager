import { describe, expect, it } from "vitest";
import { defaultBookBy, goalProgress, isOldBalance, programOfCurrency, sourcesFor, type CardOffer } from "@/modules/trips/points";

const offer = (o: Partial<CardOffer>): CardOffer => ({ card: "New card", program: "chase", points: 75_000, minSpend: 5000, windowMonths: 3, annualFee: 95, verifiedAt: null, ...o });
const base = { program: "united" as const, needed: 200_000, today: "2027-01-01", bookBy: "2027-07-01", balances: [], pace: [], bonuses: [], offers: [], monthlySpend: 4000 };

describe("points toward a trip", () => {
  it("counts the program and the bank points that become it, nothing else", () => {
    expect(sourcesFor("united")).toEqual(["united", "chase"]);
    expect(sourcesFor("aadvantage")).toEqual(["aadvantage", "citi"]);
    const p = goalProgress({
      ...base,
      balances: [
        { program: "chase", holder: "user1", balance: 90_000, asOf: "2026-12-30" },
        { program: "united", holder: "user2", balance: 20_000, asOf: "2026-12-30" },
        { program: "skymiles", holder: "user1", balance: 500_000, asOf: "2026-12-30" },
      ],
    });
    expect(p.have).toBe(110_000);
    expect(p.parts.map((x) => x.program)).toEqual(["united", "chase"]);
    expect(p.short).toBe(90_000);
  });

  it("adds usual earning and bonuses that land before booking", () => {
    const p = goalProgress({
      ...base,
      pace: [{ card: "A", program: "chase", perMonth: 10_000 }, { card: "B", program: "citi", perMonth: 10_000 }],
      bonuses: [
        { card: "A", program: "chase", points: 60_000, remaining: 900, deadline: "2027-03-01" },
        { card: "C", program: "chase", points: 60_000, remaining: 900, deadline: "2027-08-01" },
      ],
    });
    expect(p.earning).toBeGreaterThan(59_000);
    expect(p.earning).toBeLessThan(60_000);
    expect(p.bonuses).toHaveLength(1);
    expect(p.short).toBe(200_000 - 60_000 - p.earning);
  });

  it("suggests only offers normal spending meets in time, and none when on track", () => {
    const offers = [offer({ card: "ok" }), offer({ card: "too much", minSpend: 15_000 }), offer({ card: "too slow", windowMonths: 6, minSpend: 6000 }), offer({ card: "wrong points", program: "skymiles" })];
    expect(goalProgress({ ...base, offers }).offers.map((o) => o.card)).toEqual(["ok"]);
    expect(goalProgress({ ...base, needed: 1000, offers, balances: [{ program: "united", holder: "user1", balance: 1000, asOf: "2027-01-01" }] }).offers).toEqual([]);
  });

  it("reads catalog currencies and dates", () => {
    expect(programOfCurrency("United MileagePlus miles")).toBe("united");
    expect(programOfCurrency("Chase Ultimate Rewards")).toBe("chase");
    expect(programOfCurrency("cash back")).toBeNull();
    expect(programOfCurrency(null)).toBeNull();
    expect(defaultBookBy("2027-07-10", "2027-01-01")).toBe("2027-05-11");
    expect(defaultBookBy("2027-01-20", "2027-01-01")).toBe("2027-01-01");
    expect(isOldBalance("2026-10-01", "2027-01-01")).toBe(true);
    expect(isOldBalance("2026-12-01", "2027-01-01")).toBe(false);
  });
});
