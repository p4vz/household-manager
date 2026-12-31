import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshDb } from "./helpers/db";

type Ask = { task: string; payload: Record<string, unknown> & { fares?: { ref: number; to: string }[] }; prefer?: string };
const asked: Ask[] = [];
let scope: { targets: { code: string; name: string }[]; countries: string[]; region: string; note: string };
vi.mock("@/core/ai/run", () => ({
  runStructured: async (o: Ask) => {
    asked.push(o);
    if (o.payload.fares) return { fares: o.payload.fares.map((f) => ({ ref: f.ref, fit: f.to.startsWith("Party") ? "poor" : "good", why: "Calm beaches." })) };
    if ("draft" in o.payload) return { reply: "A calm beach week.", questions: ["a", "b", "c", "d"], fill: [{ field: "days", value: "8", why: "" }, { field: "travelerIds", value: "x", why: "" }] };
    return scope;
  },
  runWebResearch: vi.fn(),
}));
const urls: URL[] = [];
let answer: (p: URLSearchParams) => unknown;
vi.mock("@/core/net/outbound", () => ({
  outboundFetch: async (u: unknown) => {
    const url = new URL(String(u));
    if (url.pathname === "/account.json") return Response.json({ total_searches_left: 200 });
    if (url.pathname !== "/search.json") return new Response("{}", { status: 404 });
    urls.push(url);
    return Response.json(answer(url.searchParams));
  },
  outboundPublicGet: async () => new Response(`"departure_fk":"376217","arrival_fk":"376946"`),
}));
const trips = await import("@/modules/trips/api");
const { registerModules } = await import("@/modules/registry");

const input = {
  idea: "Somewhere warm and calm", tripType: "either" as const, when: { mode: "months" as const, months: ["2027-06"], around: null, plusMinus: 3, days: 8, daysPlusMinus: 1, note: null }, flyFrom: "PHL, EWR", distance: "any" as const, priority: "balance" as const, bases: null, nonstop: false, budget: 15000, maxFare: 2500 as number | null, pace: "balanced" as const, split: "sometimes" as const, maxTravelHours: null, stays: null, mustDos: null, avoid: null, travelerIds: [] as string[], adults: 2, childAges: [7, 3],
};
const deal = (name: string, to: string, price: number) => ({ name, country: "Portugal", price, average_price: price * 1.5, outbound_date: "2027-06-08", return_date: "2027-06-15", departure_airport_code: "EWR", arrival_airport_code: to, stops: 0 });
const day = (n: number) => new Date(Date.parse("2027-01-10T15:00:00Z") + n * 86_400_000);
const on = (n: number) => vi.setSystemTime(day(n));
const flight = (p: URLSearchParams, forAll: number) => ({ best_flights: [{ price: p.get("adults") === "1" ? Math.round(forAll / 4) : forAll, flights: [{ airline: "TAP" }] }] });
const engines = () => urls.map((u) => u.searchParams.get("engine"));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: day(0) });
  await freshDb();
  registerModules();
  vi.stubEnv("SERPAPI_KEY", "k".repeat(40));
  asked.length = 0;
  urls.length = 0;
  scope = { targets: [], region: "anywhere", countries: ["Portugal"], note: "Warm places in Portugal" };
});
afterEach(() => vi.useRealTimers());

async function start(over: Partial<typeof input> = {}) {
  const id = await trips.startPlan({ ...input, ...over });
  return { id, fares: async () => trips.planFares((await trips.getPlanRequest(id))!, "2027-01-10") };
}

describe("finding a fare without being asked", () => {
  it("judges the places, confirms the best one and announces it once", async () => {
    answer = (p) => (p.get("engine") === "google_flights_deals" ? { deals: [deal("Party Town", "FAO", 1000), deal("Lisbon", "LIS", 2400)] } : flight(p, 2450));
    const { id, fares } = await start();
    expect(await trips.runDealChecks(day(0))).toMatchObject({ fares: "ok" });
    const f = await fares();
    expect(f.looking).toBe("Warm places in Portugal");
    expect(f.finds[0]).toMatchObject({ place: "Lisbon", price: 2450, confirmed: true, airline: "TAP", fit: "good" });
    expect(f.cheapest?.place).toBe("Lisbon");
    const [d] = await trips.listFareDeals("2027-01-10");
    expect(d).toMatchObject({ url: `/trips/plan/${id}#fares`, line: expect.stringContaining("EWR to Lisbon") });
    expect(d.line).toContain("$2,450 for everyone, within what you'd pay");
    // One look a day, and the wish is read only once.
    expect(await trips.lookForFares(id, day(0))).toBe("skipped");
    on(1);
    await trips.lookForFares(id, day(1));
    expect(asked.filter((a) => !a.payload.fares)).toHaveLength(1);
    expect(asked.every((a) => a.prefer === "gemini")).toBe(true);
    expect((await trips.listFareDeals("2027-01-11"))[0].key).toBe(d.key);

    await trips.hideFare(f.finds[0].id);
    on(2);
    await trips.lookForFares(id, day(2));
    expect((await fares()).finds.map((x) => x.place)).not.toContain("Lisbon");
  });

  it("looks in the part of the world they named, and leaves out what doesn't suit", async () => {
    scope = { targets: [], region: "europe", countries: [], note: "Lakes in Europe" };
    const spot = (name: string, code: string, flight_price: number) => ({ name, country: "X", flight_price, number_of_stops: 0, destination_airport: { code } });
    let spots = [spot("Party Town", "IBZ", 1000), spot("Zurich", "ZRH", 2400)];
    answer = (p) => (p.get("engine") === "google_travel_explore" ? { destinations: spots } : flight(p, 2450));
    const { id, fares } = await start();
    await trips.lookForFares(id, day(0));
    expect(engines().slice(0, 2)).toEqual(["google_travel_explore", "google_travel_explore"]);
    expect((await fares()).finds.map((f) => f.to)).toEqual(["ZRH", "ZRH"]);
    expect((await fares()).finds[0]).toMatchObject({ confirmed: true, price: 2450 });
    spots = spots.slice(0, 1);
    on(1);
    urls.length = 0;
    expect(await trips.lookForFares(id, day(1))).toBe("failed");
    expect((await fares()).error).toContain("none to a place that suits");
    expect(engines()).toHaveLength(2);
  });

  it("turns per-person deals into totals and stays quiet over the limit", async () => {
    answer = (p) => (p.get("engine") === "google_flights_deals" ? { deals: [deal("Lisbon", "LIS", 700), deal("Porto", "OPO", 800)] } : flight(p, 2800));
    const { fares, id } = await start();
    await trips.lookForFares(id, day(0));
    expect((await fares()).finds.map((f) => [f.place, f.price, f.confirmed])).toEqual([["Lisbon", 2800, true], ["Porto", 3200, false]]);
    expect(await trips.listFareDeals("2027-01-10")).toEqual([]);
  });

  it("never announces a fare it couldn't confirm", async () => {
    answer = (p) => (p.get("engine") === "google_flights_deals" ? { deals: [deal("Lisbon", "LIS", 1000)] } : {});
    const { id, fares } = await start();
    await trips.lookForFares(id, day(0));
    expect((await fares()).finds[0].confirmed).toBe(false);
    expect((await fares()).cheapest).toBeNull();
    expect(await trips.listFareDeals("2027-01-10")).toEqual([]);
  });

  it("watches a named place day by day, and says why when nothing fits", async () => {
    scope = { targets: [{ code: "ZRH", name: "Zurich" }], region: "europe", countries: [], note: "" };
    answer = (p) => (p.get("engine") === "google_flights_calendar" ? { prices: [{ outbound_date: "2027-06-10", price: 3000 }] } : flight(p, 3000));
    const { id, fares } = await start({ idea: "Zurich" });
    await trips.lookForFares(id, day(0));
    expect(engines()).toEqual(["google_flights_calendar", "google_flights_calendar", "google_flights", "google_flights"]);
    expect((await fares()).finds[0]).toMatchObject({ place: "Zurich", leave: "2027-06-10", back: "2027-06-17", stops: 0 });
    answer = () => ({});
    on(1);
    expect(await trips.lookForFares(id, day(1))).toBe("failed");
    expect((await fares()).error).toContain("No fares fit");
    await trips.watchFares(id, false);
    on(2);
    expect(await trips.runDealChecks(day(2))).toMatchObject({ fares: "none" });
  });
});

it("goes on to hotels once the flights are booked, and stops there when told", async () => {
  answer = (p) => {
    if (p.get("engine") === "google_flights_deals") return { deals: [deal("Lisbon", "LIS", 2400)] };
    if (p.get("engine") === "google_hotels") return { properties: [{ name: "Hotel Calm", total_rate: { extracted_lowest: 1400 }, overall_rating: 4.6 }, { name: "Hotel Dear", total_rate: { extracted_lowest: 2600 } }] };
    return flight(p, 2400);
  };
  const { id, fares } = await start();
  await trips.lookForFares(id, day(0));
  const [f] = (await fares()).finds;
  await expect(trips.bookFare(f.id, { paid: 2300, arriveOn: "2027-07-01" })).rejects.toThrow("between");
  const trip = await trips.bookFare(f.id, { paid: 2300, arriveOn: "2027-06-09" });
  await expect(trips.bookFare(f.id, { paid: 2300, arriveOn: "2027-06-09" })).rejects.toThrow("already used");
  expect(await trips.tripDealStage(trip.id)).toBe("stays");
  await trips.startTripDeals(trip.id, day(0));
  let { watches } = await trips.tripPrices(trip.id, "2027-01-10");
  expect(watches).toMatchObject([{ auto: true, title: "Somewhere to stay in Lisbon, Portugal", latest: { price: 1400 }, query: { kind: "stay", checkIn: "2027-06-09", checkOut: "2027-06-15" } }]);
  const steps = await trips.listItinerary(trip.id);
  const stay = steps.find((s) => s.kind === "lodging")!;
  expect((await trips.stayOptions(trip.id)).get(stay.id)?.options).toHaveLength(2);

  // Said no: it isn't added again. Booked: nothing is left.
  await trips.deletePriceWatch(watches[0].id);
  await trips.syncTripWatches(trip.id, "2027-01-11");
  ({ watches } = await trips.tripPrices(trip.id, "2027-01-11"));
  expect(watches).toEqual([]);
  await trips.markBooked(stay.id, { provider: null, confirmation: null, cost: 1400, freeCancelUntil: null, paidWithAccountId: null });
  expect(await trips.tripDealStage(trip.id)).toBe("done");
});

it("looks up trains with Omio's ids once everything else is booked", async () => {
  answer = (p) => (p.get("engine") === "omio" ? { trains: [{ company: "SBB", price: 180, total_duration: 130 }] } : {});
  const { id } = await trips.createTripWithStops({ name: "Lakes", startDate: "2027-07-01", endDate: "2027-07-09", budget: null, notes: null, planning: null, stops: [{ place: "Zurich", country: null, arriveOn: "2027-07-01", departOn: "2027-07-05" }, { place: "Lugano", country: null, arriveOn: "2027-07-05", departOn: "2027-07-09" }] });
  await trips.addItineraryItem(id, { kind: "train", title: "Train to Lugano", startsAt: new Date("2027-07-05T10:00:00Z"), allDay: true } as unknown as Parameters<typeof trips.addItineraryItem>[1]);
  await trips.runDealChecks(day(0));
  const { watches } = await trips.tripPrices(id, "2027-01-10");
  expect(watches).toMatchObject([{ title: "Zurich to Lugano by train or ferry", latest: { price: 180 } }]);
  expect(urls[0].searchParams.get("departure_id")).toBe("376217");
});

describe("tastes", () => {
  it("sends only the travellers who go, without names, and earlier trips", async () => {
    await trips.addTraveler({ name: "Ann", kind: "adult", birthdate: null, owner: null });
    await trips.addTraveler({ name: "Mia", kind: "child", birthdate: "2023-05-01", owner: null });
    const [ann, mia] = await trips.listTravelers();
    await trips.saveTastes(ann.id, { likes: "Ann loves hiking without Mia", dislikes: null });
    await trips.saveTastes(mia.id, { likes: "Trains", dislikes: null });
    await trips.saveTastes("family", { likes: "Pools", dislikes: null });
    await trips.addPastTrip({ place: "Aruba", whenText: "2025", travelerIds: [ann.id, mia.id], liked: "Mia's pool", disliked: null, tripId: null });
    const all = await trips.tasteNotes(null);
    expect(all.people).toHaveLength(2);
    expect(all.family).toMatchObject({ likes: "Pools" });
    expect(JSON.stringify(all)).not.toMatch(/Ann|Mia/);
    const solo = await trips.tasteNotes([ann.id]);
    expect(solo).toMatchObject({ people: [{ who: "adult 1", likes: "adult 1 loves hiking without child, age 3" }], family: null, pastTrips: [{ place: "Aruba", who: ["adult 1", "child, age 3"] }] });

    const f = await trips.readDraft("trip", { draft: {}, tastes: all, said: [], today: "2027-01-10" });
    expect(f.questions).toHaveLength(3);
    expect(f.fill.map((x) => x.field)).toEqual(["days"]);
  });
});
