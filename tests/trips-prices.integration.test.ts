import { beforeEach, describe, expect, it, vi } from "vitest";
import { freshDb } from "./helpers/db";

vi.mock("@/core/ai/run", () => ({ runStructured: vi.fn(), runWebResearch: vi.fn() }));
const outboundFetch = vi.fn();
vi.mock("@/core/net/outbound", () => ({ outboundFetch: (...a: unknown[]) => outboundFetch(...a) }));
const trips = await import("@/modules/trips/api");

const now = new Date("2027-01-15T15:00:00Z");
const later = (n: number) => new Date(now.getTime() + n * 86_400_000);
let tripId: string;
let left: number;
let price: number;
const searches = () => outboundFetch.mock.calls.filter(([u]) => String(u).includes("/search.json"));
const query = { kind: "flight" as const, from: ["PHL"], to: ["ZRH"], depart: "2099-07-10", return: null, maxStops: null, adults: 2, childAges: [7, 3] };

beforeEach(async () => {
  await freshDb();
  vi.stubEnv("SERPAPI_KEY", "k".repeat(40));
  left = 200;
  price = 4000;
  outboundFetch.mockReset();
  outboundFetch.mockImplementation(async (u: unknown) => {
    const url = String(u);
    if (url.includes("serpapi.com/account.json")) return Response.json({ total_searches_left: left });
    if (url.includes("serpapi.com/search.json")) return Response.json({ best_flights: [{ price, flights: [{ airline: "SWISS" }] }] });
    return new Response("{}", { status: 404 });
  });
  ({ id: tripId } = await trips.createTrip({ name: "Alps", places: [], startDate: "2099-07-10", endDate: "2099-07-17", budget: null }));
});

describe("price watches", () => {
  it("checks once a day, records it and announces a target once", async () => {
    const id = await trips.addPriceWatch(tripId, { query, target: 3800 });
    expect(await trips.runPriceChecks(now)).toEqual({ status: "ok", checked: 1, failed: 0 });
    expect(await trips.runPriceChecks(now)).toEqual({ status: "ok", checked: 0, failed: 0 });
    expect(searches()).toHaveLength(1);
    expect(await trips.listDeals("2027-01-15")).toEqual([]);

    price = 3700;
    await trips.runPriceChecks(later(1));
    const [deal] = await trips.listDeals("2027-01-16");
    expect(deal).toMatchObject({ line: "PHL to ZRH is $3,700, at or below your price", url: "/trips/alps/prices" });
    price = 3690;
    await trips.runPriceChecks(later(2));
    expect((await trips.listDeals("2027-01-17"))[0].key).toBe(deal.key);

    const { watches } = await trips.tripPrices(tripId, "2027-01-17");
    expect(watches[0]).toMatchObject({ checks: 3, deal: "target", latest: { price: 3690 }, lowest: { price: 3690 } });
    await trips.deletePriceWatch(id);
    expect((await trips.tripPrices(tripId, "2027-01-17")).watches).toEqual([]);
  });

  it("stops before the month's searches run out, and for cancelled trips", async () => {
    await trips.addPriceWatch(tripId, { query, target: null });
    left = 10;
    expect(await trips.runPriceChecks(now)).toMatchObject({ checked: 0 });
    left = 200;
    await trips.cancelTrip(tripId);
    expect(await trips.runPriceChecks(now)).toMatchObject({ checked: 0 });
    expect(searches()).toHaveLength(0);
  });

  it("keeps the reason a check failed and never the key", async () => {
    const id = await trips.addPriceWatch(tripId, { query, target: null });
    outboundFetch.mockImplementation(async () => new Response("no", { status: 429 }));
    expect(await trips.checkPrice(id, now)).toBe("failed");
    const { watches } = await trips.tripPrices(tripId, "2027-01-15");
    expect(watches[0].lastError).toContain("used up");
    expect(JSON.stringify(watches)).not.toContain("kkkk");
  });

  it("does nothing without a key and refuses past dates", async () => {
    vi.stubEnv("SERPAPI_KEY", "");
    expect(await trips.runPriceChecks(now)).toMatchObject({ status: "skipped" });
    await expect(trips.addPriceWatch(tripId, { query: { ...query, depart: "2020-01-01" }, target: null })).rejects.toThrow("future");
  });
});
