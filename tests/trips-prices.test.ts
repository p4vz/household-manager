import { describe, expect, it } from "vitest";
import { FlightQuerySchema, HotelQuerySchema, checkEvery, dealReason, isDue, isNewDeal, readQuote, sameHotel, searchParams } from "@/modules/trips/prices";

const flight = FlightQuerySchema.parse({ kind: "flight", from: "phl, ewr", to: "ZRH", depart: "2027-07-10", return: "2027-07-17", maxStops: 1, adults: 2, childAges: [7, 1] });
const hotel = HotelQuerySchema.parse({ kind: "hotel", hotel: "Hotel Schönegg Wengen", checkIn: "2027-07-12", checkOut: "2027-07-15", freeCancellation: true, adults: 2, childAges: [7, 0] });

describe("price searches", () => {
  it("asks for the right search", () => {
    expect(searchParams(flight)).toMatchObject({ engine: "google_flights", departure_id: "PHL,EWR", type: "1", stops: "2", children: "1", infants_on_lap: "1" });
    expect(searchParams({ ...flight, return: null, maxStops: null })).not.toHaveProperty("stops");
    expect(searchParams({ ...flight, return: null }).type).toBe("2");
    expect(searchParams(hotel)).toMatchObject({ engine: "google_hotels", children: "2", children_ages: "7,1", free_cancellation: "true" });
  });

  it("explains bad input", () => {
    expect(FlightQuerySchema.safeParse({ ...flight, from: "Philadelphia", to: "ZRH" }).error?.issues[0].message).toContain("three-letter");
    expect(HotelQuerySchema.safeParse({ ...hotel, checkOut: "2027-07-12" }).error?.issues[0].message).toContain("after check-in");
  });

  it("reads the cheapest flight, ignoring ones without a price", () => {
    const q = readQuote(flight, {
      search_metadata: { google_flights_url: "https://www.google.com/travel/flights?tfs=x" },
      best_flights: [{ price: 4100, flights: [{ airline: "SWISS" }] }, { flights: [{ airline: "Free Air" }] }],
      other_flights: [{ price: 3600, flights: [{ airline: "Lufthansa" }, { airline: "SWISS" }] }],
      price_insights: { typical_price_range: [3700, 5200] },
    });
    expect(q).toEqual({ price: 3600, detail: "Lufthansa, SWISS, 1 stop", typicalLow: 3700, typicalHigh: 5200, url: "https://www.google.com/travel/flights?tfs=x" });
    expect(readQuote(flight, { error: "Google hasn't returned any results for this query." })).toContain("No flights");
    expect(readQuote(flight, { best_flights: [{ price: 1, flights: [] }], search_metadata: { google_flights_url: "https://evil.example" } })).toMatchObject({ url: "https://www.google.com/travel/flights" });
  });

  it("only takes the hotel asked for, alone or in a list", () => {
    const rate = (n: number) => ({ total_rate: { extracted_lowest: n } });
    expect(readQuote(hotel, { name: "Hotel Schonegg", ...rate(900) })).toMatchObject({ price: 900 });
    expect(readQuote(hotel, { properties: [{ name: "Hotel Falken", ...rate(500) }, { name: "Schönegg", ...rate(880) }] })).toMatchObject({ price: 880 });
    expect(readQuote(hotel, { properties: [{ name: "Hotel Falken", ...rate(500) }] })).toContain("full name");
    expect(sameHotel("The Hotel", "The Resort")).toBe(false);
  });
});

describe("what is worth telling", () => {
  it("their number wins; otherwise below usual or well below recent", () => {
    expect(dealReason({ price: 100, typicalLow: 200 }, 90, [])).toBeNull();
    expect(dealReason({ price: 90, typicalLow: null }, 90, [])).toBe("target");
    expect(dealReason({ price: 190, typicalLow: 200 }, null, [])).toBe("low");
    expect(dealReason({ price: 90, typicalLow: null }, null, [100, 100, 100, 100])).toBeNull();
    expect(dealReason({ price: 90, typicalLow: null }, null, [100, 100, 100, 100, 300])).toBe("drop");
  });

  it("doesn't repeat itself", () => {
    const last = { price: 1000, on: "2027-01-01" };
    expect(isNewDeal(990, last, "2027-01-03")).toBe(false);
    expect(isNewDeal(950, last, "2027-01-03")).toBe(true);
    expect(isNewDeal(1000, last, "2027-01-15")).toBe(true);
  });

  it("keeps all watches inside the free allowance", () => {
    for (const n of [1, 6, 7, 20, 60]) expect((n * 31) / checkEvery(n)).toBeLessThanOrEqual(200);
    expect(checkEvery(6)).toBe(1);
    expect(isDue({ lastTriedOn: "2027-01-01" }, 20, "2027-01-03")).toBe(false);
    expect(isDue({ lastTriedOn: null }, 20, "2027-01-03")).toBe(true);
  });
});
