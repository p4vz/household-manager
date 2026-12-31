import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshDb } from "./helpers/db";
import { swissRoute } from "./helpers/swiss-route";

const runStructured = vi.fn();
const runWebResearch = vi.fn();
vi.mock("@/core/ai/run", () => ({
  runStructured: (...a: unknown[]) => runStructured(...a),
  runWebResearch: (...a: unknown[]) => runWebResearch(...a),
}));
const outboundFetch = vi.fn();
vi.mock("@/core/net/outbound", () => ({ outboundFetch: (...a: unknown[]) => outboundFetch(...a) }));

const trips = await import("@/modules/trips/api");
const { registerModules } = await import("@/modules/registry");

const base = {
  idea: "A week in Switzerland by train with Danya Aprelev",
  tripType: "explore" as const,
  when: { mode: "months" as const, months: ["2027-07"], around: null, plusMinus: 3, days: 8, daysPlusMinus: 1, note: null },
  flyFrom: "PHL, EWR",
  distance: "any" as const,
  priority: "balance" as const,
  bases: null,
  nonstop: false,
  budget: 15000,
  pace: "balanced" as const,
  split: "sometimes" as const,
  maxTravelHours: null,
  stays: null,
  mustDos: null,
  avoid: null,
  travelerIds: [] as string[],
  adults: 2,
  childAges: [7, 3],
};
const idea = (title: string) => ({
  title, where: "Switzerland", style: "explore", surprise: false, summary: "s", vibe: "calm", fit: { level: "good", why: "w" }, walking: "some", highlights: ["Lake"], tradeOff: "t", bestTime: "b",
  suggestedLeave: "2027-07-10", days: 8, travelHours: 11, gettingThere: "Nonstop", costLow: 9000, costHigh: 7000, airport: "zrh", glutenFree: "",
  points: [{ on: "stay", what: "Hotel", program: "Made-up Miles", how: "h" }], factRef: 0,
});
const nothing = { reply: "Take the first.", marks: [], dials: { months: null, around: null, plusMinus: null, days: null, budget: null, nonstopOnly: null, maxTravelHours: null, bases: null, pace: null, distance: null, priority: null, mustDos: null, avoid: null }, next: "nothing" };

/** Answers for every slot asked about, three each. */
const ideasFor = (opts: { payload: { slots: { slot: number }[] } }) => ({
  ideas: opts.payload.slots.flatMap(({ slot }) =>
    (["easy", "adventure", "rainy_day"] as const).map((mood) => ({ slot, title: `${mood} ${slot}`, description: "Nice.", mood, suits: "everyone", hours: 2, cost: 40, bookAhead: false })),
  ),
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-31T15:00:00Z") });
  await freshDb();
  registerModules();
  vi.stubEnv("HOUSEHOLD_LEGAL_NAMES", "Daniel Aprelev=Danya");
  vi.stubEnv("SERPAPI_KEY", "");
  outboundFetch.mockReset();
  outboundFetch.mockImplementation(async () => new Response("{}", { status: 404 }));
  runStructured.mockReset();
  runWebResearch.mockReset();
  runWebResearch.mockImplementation(async (o: { payload: { items?: { ref: number; name: string }[] } }) => ({
    output: o.payload.items
      ? { items: o.payload.items.map(({ ref, name }) => ({ ref, exists: name === "Dragon Palace" ? "no" : "yes", url: name === "High mountain railway" ? "https://example.com/a" : "https://invented.example", priceUsd: 500, priceNote: "" })) }
      : { facts: [{ fact: "Trains run hourly.", url: "https://example.com/a" }] },
    notes: "",
    sources: [{ url: "https://example.com/a", title: "A" }, { url: "http://insecure.example", title: null }],
  }));
});
afterEach(() => vi.useRealTimers());

/** A request with two ideas, the first kept, and one route built from it. */
async function planned() {
  runStructured.mockResolvedValueOnce({ ideas: [idea("Lakes"), idea("Peaks")] });
  const id = await trips.startPlan(base);
  await trips.runPlan(id);
  await trips.markOption(id, "i1", "keep");
  runStructured.mockResolvedValueOnce({ routes: [swissRoute()] });
  await trips.askForRound(id, { kind: "routes", ideaIds: [] });
  await trips.runPlan(id);
  return id;
}

describe("trip planner", () => {
  it("starts wide, without sending names or ISO dates", async () => {
    await trips.addTraveler({ name: "Danya", kind: "child", birthdate: "2019-08-01", owner: null });
    const [child] = await trips.listTravelers();
    runStructured.mockResolvedValueOnce({ ideas: [idea("Lakes"), idea("Peaks")] });
    const id = await trips.startPlan({ ...base, travelerIds: [child.id] });
    await trips.runPlan(id);

    const request = (await trips.getPlanRequest(id))!;
    expect(request).toMatchObject({ status: "ready", stage: "ideas", brief: { party: { travelers: ["child, age 7"], glutenFree: false } } });
    // Tidied, tied to a page that was read, and without points nobody has.
    expect(request.ideas[0]).toMatchObject({ id: "i1", mark: null, costLow: 7000, costHigh: 9000, airport: "ZRH", source: "https://example.com/a", points: [] });
    expect(request.sources.map((s) => s.url)).toEqual(["https://example.com/a"]);
    const sent = JSON.stringify([runWebResearch.mock.calls[0][0].payload, runStructured.mock.calls[0][0].payload]);
    expect(sent).not.toContain("Aprelev");
    expect(sent).toContain("July 2027");
    expect(sent).toContain("Trains run hourly.");
  });

  it("needs nothing but who is going, and assumes the coeliac diet until travellers are on file", async () => {
    const id = await trips.startPlan({ ...base, idea: "Surprise us", when: { ...base.when, mode: "any", months: [], days: null } });
    expect((await trips.getPlanRequest(id))!.brief.party).toEqual({ travelers: ["adult", "adult", "child, age 7", "child, age 3"], glutenFree: true });
  });

  it("builds routes from kept ideas and takes out what doesn't exist", async () => {
    const id = await planned();
    const r = (await trips.getPlanRequest(id))!;
    expect(runStructured.mock.calls[1][0].payload.ideas.map((i: { title: string }) => i.title)).toEqual(["Lakes"]);
    expect(r).toMatchObject({ status: "ready", stage: "routes" });
    expect(r.ideas).toHaveLength(2);
    const [route] = r.routes;
    expect(route.stops[0].sights.map((s) => s.name)).toEqual(["Chapel Bridge"]);
    expect(route.vetted!["high mountain railway"]).toMatchObject({ found: "yes", price: 500 });
    // A page the search never returned proves nothing, and neither does its price.
    expect(route.vetted!["chapel bridge"]).toMatchObject({ found: "unsure", url: "", price: null });
    expect(route.points).toEqual([]);
  });

  it("adds a new round to what is there, and tells Claude what was kept and dropped", async () => {
    const id = await planned();
    await trips.markOption(id, "i2", "drop");
    runStructured.mockResolvedValueOnce({ ideas: [idea("Beach")] });
    expect(await trips.askForRound(id, { kind: "ideas" })).toBe(true);
    expect(await trips.askForRound(id, { kind: "ideas" })).toBe(false); // already running
    await trips.runPlan(id);
    expect(runStructured.mock.calls.at(-1)![0].payload).toMatchObject({ kept: ["Lakes (Switzerland)"], dropped: ["Peaks (Switzerland)"] });
    const r = (await trips.getPlanRequest(id))!;
    expect(r.stage).toBe("ideas");
    expect(r.ideas.map((i) => [i.id, i.mark])).toEqual([["i3", null], ["i1", "keep"], ["i2", "drop"]]);
    expect(r.routes).toHaveLength(1);
  });

  it("answers the chat, turns dials it was asked to, and starts the next round itself", async () => {
    const id = await planned();
    const answer = {
      ...nothing,
      reply: "Looking in August.",
      marks: [{ id: "r1", mark: "drop" }, { id: "r99", mark: "keep" }],
      dials: { ...nothing.dials, months: ["2027-08", "1999-01"], nonstopOnly: true, days: 900 },
      next: "build_routes",
    };
    runStructured.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date("2026-12-31T15:01:00Z"));
      return answer;
    });
    runStructured.mockResolvedValueOnce({ routes: [{ ...swissRoute(), title: "August version" }] });
    expect(await trips.sayInPlan(id, "user2", "What about August, nonstop only?")).toBe(true);
    await trips.runPlan(id);
    const r = (await trips.getPlanRequest(id))!;
    expect(r.brief).toMatchObject({ nonstop: true, when: { mode: "months", months: ["2027-08"], days: 8 } });
    expect(r.routes.map((x) => [x.id, x.title, x.mark])).toEqual([["r2", "August version", null], ["r1", "Lake and mountains", "drop"]]);
    expect((await trips.listPlanMessages(id)).map((m) => [m.from, m.text])).toEqual([["user2", "What about August, nonstop only?"], ["claude", "Looking in August."]]);
  });

  it("answers a message sent while it was busy once it is done", async () => {
    const id = await trips.startPlan(base);
    runStructured.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date("2026-12-31T15:01:00Z"));
      expect(await trips.sayInPlan(id, "user1", "Somewhere warm please")).toBe(false);
      return { ideas: [idea("Lakes")] };
    });
    runStructured.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date("2026-12-31T15:02:00Z"));
      return nothing;
    });
    await trips.runPlan(id);
    expect((await trips.listPlanMessages(id)).map((m) => m.from)).toEqual(["user1", "claude"]);
    expect((await trips.getPlanRequest(id))!.status).toBe("ready");
  });

  it("still plans when the web lookup fails, and can be retried when planning fails", async () => {
    runWebResearch.mockRejectedValue(new Error("offline"));
    runStructured.mockRejectedValueOnce(new Error("limit"));
    const id = await trips.startPlan(base);
    await trips.runPlan(id);
    expect((await trips.getPlanRequest(id))!.status).toBe("failed");
    expect(await trips.askForRound(id, "again")).toBe(true);
    runStructured.mockResolvedValueOnce({ ideas: [idea("Lakes")] });
    await trips.runPlan(id);
    expect(await trips.getPlanRequest(id)).toMatchObject({ status: "ready", sources: [], error: null });
    // Routes come back unchecked rather than not at all.
    runStructured.mockResolvedValueOnce({ routes: [swissRoute()] });
    await trips.askForRound(id, { kind: "routes", ideaIds: ["i1"] });
    await trips.runPlan(id);
    expect((await trips.getPlanRequest(id))!).toMatchObject({ status: "ready", routes: [{ vetted: null }] });
  });

  it("keeps what was found when a later round fails", async () => {
    const id = await planned();
    await trips.askForRound(id, "again");
    runStructured.mockResolvedValueOnce({ routes: [] });
    await trips.runPlan(id);
    const r = (await trips.getPlanRequest(id))!;
    expect([r.status, r.routes.length]).toEqual(["ready", 1]);
    expect(r.error).toContain("No route");
  });

  it("finds the cheapest nonstop date, confirms the fare is for everyone, and prices the stays", async () => {
    const id = await planned();
    vi.stubEnv("SERPAPI_KEY", "k".repeat(40));
    const asked: URLSearchParams[] = [];
    outboundFetch.mockImplementation(async (u: unknown) => {
      const q = new URL(String(u)).searchParams;
      asked.push(q);
      if (q.get("engine") === "google_flights_calendar") return Response.json({ prices: q.get("departure_id") === "EWR" ? [{ outbound_date: "2027-07-14", price: 3500 }, { outbound_date: "2027-07-15", price: 3700 }] : [] });
      if (q.get("engine") === "google_flights") return Response.json({ best_flights: [{ price: q.get("adults") === "2" ? 3600 : 950, flights: [{ airline: "SWISS" }] }] });
      return Response.json({ properties: [{ name: "Hotel Lake", link: "https://lake.example", total_rate: { extracted_lowest: 800 }, overall_rating: 4.6 }] });
    });
    await trips.checkRoutePrices(id, "r1");
    const [route] = (await trips.getPlanRequest(id))!.routes;
    expect(route.pricingSince).toBeNull();
    expect(route.prices).toMatchObject({ leave: "2027-07-14", flight: { total: 3600, from: "EWR", detail: "SWISS, nonstop, for all 4", otherDates: [{ leave: "2027-07-15" }] } });
    expect(asked.filter((q) => q.get("engine") === "google_hotels").map((q) => q.get("check_in_date"))).toEqual(["2027-07-15", "2027-07-17"]);
    expect(asked[0].get("stops")).toBe("1");

    // Picked on that date, the trip carries the checked prices and says so.
    const trip = await trips.chooseRoute(id, "r1", "2027-07-14");
    const steps = await trips.listItinerary(trip.id);
    expect(steps.find((s) => s.kind === "flight")).toMatchObject({ cost: 3600, notes: expect.stringContaining("Google Flights, 31 December 2026") });

    // Then a hotel is chosen for one stay.
    const stay = steps.find((s) => s.kind === "lodging")!;
    await trips.findStays(stay.id);
    await expect(trips.pickStay(stay.id, "Another")).rejects.toThrow("out of date");
    await trips.pickStay(stay.id, "Hotel Lake");
    expect((await trips.listItinerary(trip.id)).find((s) => s.id === stay.id)).toMatchObject({ title: "Hotel Lake", cost: 800, bookingUrl: "https://lake.example", bookingStatus: "needs_booking" });
    await trips.updateKeyPoint(stay.id, { firmness: "fixed", freeCancelUntil: null, moveDays: 1 });
    expect((await trips.stayOptions(trip.id)).size).toBe(0); // the dates moved
  });

  it("falls back to a layover only when there is no nonstop, and shows no fare it can't confirm", async () => {
    const id = await planned();
    vi.stubEnv("SERPAPI_KEY", "k".repeat(40));
    const stops: (string | null)[] = [];
    outboundFetch.mockImplementation(async (u: unknown) => {
      const q = new URL(String(u)).searchParams;
      if (q.get("engine") === "google_flights_calendar") {
        stops.push(q.get("stops"));
        return Response.json({ prices: q.get("stops") === "0" ? [{ outbound_date: "2027-07-14", price: 900 }] : [] });
      }
      if (q.get("engine") === "google_flights") return Response.json({ best_flights: [{ price: 900, flights: [{}, {}] }] });
      return Response.json({ properties: [] });
    });
    await trips.checkRoutePrices(id, "r1");
    expect(stops).toEqual(["1", "1", "0"]);
    expect((await trips.getPlanRequest(id))!.routes[0].prices).toMatchObject({ flight: { error: expect.stringContaining("per person") }, stays: [{ error: expect.any(String) }, { error: expect.any(String) }] });
  });

  it("makes one trip from the chosen route, with nothing out of place", async () => {
    const id = await planned();
    await expect(trips.chooseRoute(id, "r1", "2026-12-01")).rejects.toThrow("future");
    const results = await Promise.allSettled([trips.chooseRoute(id, "r1", "2027-07-10"), trips.chooseRoute(id, "r1", "2027-07-10")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await trips.listTrips()).toHaveLength(1);
    expect(await trips.listPlanRequests()).toHaveLength(0);

    const [{ slug }] = await trips.listTrips();
    const plan = (await trips.tripPlan(slug, "2027-01-01"))!;
    expect(plan.trip).toMatchObject({ startDate: "2027-07-10", endDate: "2027-07-17", destination: "Lucerne, Wengen" });
    expect(plan.issues).toEqual([]);
    expect(plan.slots).toHaveLength(9);
    expect(plan.order.now.map((s) => s.kind)).toEqual(["flight", "flight", "lodging", "lodging", "activity"]);
    expect(plan.decision).toMatchObject({ next: { title: "book Philadelphia to Zurich, then train to Lucerne" }, booked: 0, total: 5 });

    // Moving the second stay a day later leaves a night with no bed.
    const stay = plan.steps.filter((s) => s.kind === "lodging")[1];
    await trips.updateKeyPoint(stay.id, { firmness: "fixed", freeCancelUntil: null, moveDays: 1 });
    expect((await trips.tripPlan(slug, "2027-01-01"))!.issues.join(" ")).toContain("No place to stay on the night of");
  });

  it("fills open time per place, keeps going when one place fails, and picks for groups", async () => {
    const trip = await trips.chooseRoute(await planned(), "r1", "2027-07-10");
    const claimed = await trips.claimIdeas(trip.id);
    expect(claimed).toHaveLength(9);
    expect(await trips.claimIdeas(trip.id)).toHaveLength(0); // already being filled
    runStructured.mockReset();
    runStructured.mockRejectedValueOnce(new Error("limit")).mockImplementation(async (o) => ideasFor(o));
    await trips.fillIdeas(trip.id, claimed);
    const slots = await trips.openTime(trip.id);
    expect(slots.filter((s) => s.ideasStatus === "failed")).toHaveLength(3); // Lucerne
    expect(slots.filter((s) => s.ideasStatus === "ready").every((s) => s.options.length === 3)).toBe(true);
    expect(await trips.claimIdeas(trip.id)).toHaveLength(3); // only the failed ones

    const slot = slots.find((s) => s.options.length)!;
    const picks = async () => (await trips.openTime(trip.id)).find((s) => s.id === slot.id)!.options.map((o) => o.pickedFor);
    await trips.pickOption(slot.options[0].id, "all");
    await trips.pickOption(slot.options[1].id, "one");
    await trips.pickOption(slot.options[2].id, "two");
    expect(await picks()).toEqual([null, "one", "two"]);
    await trips.pickOption(slot.options[0].id, "all");
    expect(await picks()).toEqual(["all", null, null]);
    await trips.pickOption(slot.options[0].id, null);
    expect(await picks()).toEqual([null, null, null]);
  });

  it("lets open time and own ideas be added to a trip entered by hand", async () => {
    const { id, slug } = await trips.createTrip({ name: "Plan", startDate: "2027-05-01", endDate: "2027-05-03", places: ["Cape May"], budget: null });
    expect(slug).toBe("plan-2"); // /trips/plan is a page
    await expect(trips.addOpenTime(id, { onDate: "2027-05-09", part: "day" })).rejects.toThrow("outside");
    await trips.addOpenTime(id, { onDate: "2027-05-02", part: "day" });
    const [slot] = await trips.openTime(id);
    await trips.addOption(slot.id, { title: "Beach", description: null, cost: null });
    expect((await trips.openTime(id))[0].options[0]).toMatchObject({ title: "Beach", source: "person" });
  });
});
