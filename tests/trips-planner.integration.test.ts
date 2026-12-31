import { beforeEach, describe, expect, it, vi } from "vitest";
import { freshDb } from "./helpers/db";
import { swissRoute } from "./helpers/swiss-route";

const runStructured = vi.fn();
const runWebResearch = vi.fn();
vi.mock("@/core/ai/run", () => ({
  runStructured: (...a: unknown[]) => runStructured(...a),
  runWebResearch: (...a: unknown[]) => runWebResearch(...a),
}));
vi.mock("@/core/net/outbound", () => ({ outboundFetch: async () => new Response("{}", { status: 404 }) }));

const trips = await import("@/modules/trips/api");
const { registerModules } = await import("@/modules/registry");

const base = {
  idea: "A week in Switzerland by train with Danya Aprelev",
  tripType: "explore" as const,
  earliest: "2027-07-10",
  latest: "2027-08-10",
  nights: 7,
  flyFrom: "PHL",
  budget: null,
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

/** Answers for every slot asked about, three each. */
const ideasFor = (opts: { payload: { slots: { slot: number }[] } }) => ({
  ideas: opts.payload.slots.flatMap(({ slot }) =>
    (["easy", "adventure", "rainy_day"] as const).map((mood) => ({ slot, title: `${mood} ${slot}`, description: "Nice.", mood, suits: "everyone", hours: 2, cost: 40, bookAhead: false })),
  ),
});

beforeEach(async () => {
  await freshDb();
  registerModules();
  vi.stubEnv("HOUSEHOLD_LEGAL_NAMES", "Daniel Aprelev=Danya");
  runStructured.mockReset();
  runWebResearch.mockReset();
  runWebResearch.mockResolvedValue({ output: { facts: ["Trains run hourly."] }, notes: "", sources: [{ url: "https://example.com/a", title: "A" }, { url: "http://insecure.example", title: null }] });
});

async function planned() {
  runStructured.mockResolvedValueOnce({ routes: [swissRoute()] });
  const id = await trips.startPlan(base);
  await trips.runPlan(id);
  return id;
}

describe("trip planner", () => {
  it("turns a request into routes without sending names or ISO dates", async () => {
    await trips.addTraveler({ name: "Danya", kind: "child", birthdate: "2019-08-01", owner: null });
    const [child] = await trips.listTravelers();
    runStructured.mockResolvedValueOnce({ routes: [swissRoute()] });
    const id = await trips.startPlan({ ...base, travelerIds: [child.id] });
    await trips.runPlan(id);

    const request = (await trips.getPlanRequest(id))!;
    expect(request.status).toBe("ready");
    expect(request.brief.party).toEqual({ travelers: ["child, age 7"], glutenFree: false });
    expect(request.sources.map((s) => s.url)).toEqual(["https://example.com/a"]);
    const sent = JSON.stringify([runWebResearch.mock.calls[0][0].payload, runStructured.mock.calls[0][0].payload]);
    expect(sent).not.toContain("Aprelev");
    expect(sent).toContain("10 July 2027");
    expect(sent).toContain("Trains run hourly.");
  });

  it("assumes the coeliac diet until travellers are on file, and needs dates that fit", async () => {
    const id = await trips.startPlan(base);
    expect((await trips.getPlanRequest(id))!.brief.party).toEqual({ travelers: ["adult", "adult", "child, age 7", "child, age 3"], glutenFree: true });
    await expect(trips.startPlan({ ...base, latest: "2027-07-12" })).rejects.toThrow("closer together");
  });

  it("still plans when the web lookup fails, and can be retried when planning fails", async () => {
    runWebResearch.mockRejectedValue(new Error("offline"));
    runStructured.mockRejectedValueOnce(new Error("limit"));
    const id = await trips.startPlan(base);
    await trips.runPlan(id);
    expect((await trips.getPlanRequest(id))!.status).toBe("failed");

    expect(await trips.retryPlan(id)).toBe(true);
    expect(await trips.retryPlan(id)).toBe(false); // already running
    runStructured.mockResolvedValueOnce({ routes: [swissRoute()] });
    await trips.runPlan(id);
    expect(await trips.getPlanRequest(id)).toMatchObject({ status: "ready", sources: [], error: null });
  });

  it("keeps the routes already found when a second look fails", async () => {
    const id = await planned();
    await trips.retryPlan(id);
    runStructured.mockResolvedValueOnce({ routes: [] });
    await trips.runPlan(id);
    const r = (await trips.getPlanRequest(id))!;
    expect(r.status).toBe("ready");
    expect(r.routes).toHaveLength(1);
    expect(r.error).toContain("No route");
  });

  it("makes one trip from the chosen route, with nothing out of place", async () => {
    const id = await planned();
    await expect(trips.chooseRoute(id, 0, "2027-08-09")).rejects.toThrow("inside the dates");
    const results = await Promise.allSettled([trips.chooseRoute(id, 0, "2027-07-10"), trips.chooseRoute(id, 0, "2027-07-10")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await trips.listTrips()).toHaveLength(1);
    expect(await trips.listPlanRequests()).toHaveLength(0);

    const [{ slug }] = await trips.listTrips();
    const plan = (await trips.tripPlan(slug, "2027-01-01"))!;
    expect(plan.trip).toMatchObject({ startDate: "2027-07-10", endDate: "2027-07-17", destination: "Lucerne, Wengen" });
    expect(plan.issues).toEqual([]);
    expect(plan.slots).toHaveLength(9);
    expect(plan.order.now.map((s) => s.kind)).toEqual(["flight", "flight", "lodging", "lodging", "activity"]);

    // Moving the second stay a day later leaves a night with no bed.
    const stay = plan.steps.filter((s) => s.kind === "lodging")[1];
    await trips.updateKeyPoint(stay.id, { firmness: "fixed", freeCancelUntil: null, moveDays: 1 });
    expect((await trips.tripPlan(slug, "2027-01-01"))!.issues.join(" ")).toContain("No place to stay on the night of");
  });

  it("fills open time per place, keeps going when one place fails, and picks for groups", async () => {
    const trip = await trips.chooseRoute(await planned(), 0, "2027-07-10");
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
