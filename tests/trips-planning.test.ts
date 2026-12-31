import { describe, expect, it } from "vitest";
import { scrubReferenceText } from "@/core/ai/sanitize";
import {
  bookingOrder,
  checkRoutes,
  dateInWords,
  planIssues,
  routeSlots,
  routeSteps,
  routeStops,
  addOptions,
  knownUrl,
  nextDecision,
  readBrief,
  readRoute,
  withNights,
  type CheckStep,
  type PlanBrief,
  type PlanRoute,
} from "@/modules/trips/planning";
import { swissRoute } from "./helpers/swiss-route";

const START = "2027-07-10";

describe("proposed routes", () => {
  it("keeps only routes with the length asked for and a journey into each stop and home", () => {
    const good = swissRoute();
    const tooLong = { ...good, stops: [{ ...good.stops[0], nights: 9 }, good.stops[1]] };
    const noWayHome = { ...good, legs: good.legs.slice(0, 2) };
    const empty = { ...good, stops: [], legs: good.legs.slice(0, 1) };
    expect(checkRoutes([tooLong, good, noWayHome, empty], { min: 6, max: 8 })).toHaveLength(1);
    // Nothing fits: the nearest is better than nothing.
    expect(checkRoutes([tooLong, good], { min: 2, max: 3 }).map((r) => r.stops[0].nights)).toEqual([2]);
  });

  it("drops key points outside the stay and tidies costs", () => {
    const base = swissRoute();
    const r: PlanRoute = { ...base, costLow: 9000, costHigh: 7000, keyPoints: [...base.keyPoints, { ...base.keyPoints[0], day: 0 }, { ...base.keyPoints[0], day: 7 }] };
    const [out] = checkRoutes([r], { min: 7, max: 7 });
    expect([out.costLow, out.costHigh]).toEqual([7000, 9000]);
    expect(out.keyPoints.map((k) => k.day)).toEqual([4]);
  });
});

describe("chosen route", () => {
  it("dates the stops from the leaving day, after an overnight flight", () => {
    expect(routeStops(swissRoute(), START)).toEqual([
      { place: "Lucerne", country: "Switzerland", arriveOn: "2027-07-11", departOn: "2027-07-13" },
      { place: "Wengen", country: "Switzerland", arriveOn: "2027-07-13", departOn: "2027-07-17" },
    ]);
  });

  it("makes flights and stays fixed and to be booked, and trains flexible", () => {
    const steps = routeSteps(swissRoute(), START);
    expect(steps.map((s) => [s.kind, s.startOn, s.endOn, s.firmness, s.bookingStatus])).toEqual([
      ["flight", "2027-07-10", "2027-07-11", "fixed", "needs_booking"],
      ["train", "2027-07-13", null, "flexible", "idea"],
      ["flight", "2027-07-17", null, "fixed", "needs_booking"],
      ["lodging", "2027-07-11", "2027-07-13", "fixed", "needs_booking"],
      ["lodging", "2027-07-13", "2027-07-17", "fixed", "needs_booking"],
      ["activity", "2027-07-14", null, "fixed", "needs_booking"],
    ]);
    expect(steps[4].cost).toBe(1600);
  });

  it("leaves the rest open, around key points", () => {
    const parts = (pace: "relaxed" | "balanced") => routeSlots(swissRoute(), START, pace).map((s) => `${s.date.slice(8)} ${s.part}`);
    expect(parts("balanced")).toEqual(["11 afternoon", "12 morning", "12 afternoon", "13 afternoon", "14 afternoon", "15 morning", "15 afternoon", "16 morning", "16 afternoon"]);
    expect(parts("relaxed")).toEqual(["11 afternoon", "12 day", "13 afternoon", "14 afternoon", "15 day", "16 day"]);
  });
});

describe("changing a route", () => {
  it("moves key points with their place when nights change, and drops ones that no longer fit", () => {
    const longer = withNights(swissRoute(), [4, 4]);
    expect(longer.keyPoints.map((k) => k.day)).toEqual([6]);
    expect([longer.costLow, longer.costHigh]).toEqual([8300, 10300]);
    expect(withNights(swissRoute(), [2, 1]).keyPoints).toEqual([]);
  });

  it("reads requests and routes saved before the funnel", () => {
    const old = { idea: "x", tripType: "either", earliest: "2027-07-01", latest: "2027-07-20", nights: 7, flyFrom: "PHL", budget: null, pace: "balanced", split: "together", maxTravelHours: null, stays: null, mustDos: null, avoid: null, party: { travelers: ["adult"], glutenFree: false } } as unknown as PlanBrief;
    expect(readBrief(old).when).toMatchObject({ mode: "around", around: "2027-07-07", plusMinus: 6, days: 8 });
    expect(readRoute({ title: "t", summary: "", tradeOff: "", arrivalDay: 0, costLow: 1, costHigh: 2, legs: [], keyPoints: [], stops: [] }, 0)).toMatchObject({ id: "r1", mark: null, vetted: null, points: [] });
  });

  it("numbers new options after the highest one so far, and puts them first", () => {
    const out = addOptions("i", [{ id: "i2" }, { id: "i1" }], [{ a: 1 }]);
    expect(out.map((o) => o.id)).toEqual(["i3", "i2", "i1"]);
  });

  it("links only to pages the search returned", () => {
    const sources = [{ url: "https://www.sbb.ch/en/" }];
    expect(knownUrl("https://www.sbb.ch/en#x", sources)).toBe("https://www.sbb.ch/en#x");
    expect(knownUrl("https://made-up.example", sources)).toBe("");
  });
});

describe("plan checks", () => {
  const step = (id: string, over: Partial<CheckStep> = {}): CheckStep => ({
    id,
    kind: "activity",
    title: id,
    startsAt: new Date("2027-07-12T12:00:00Z"),
    endsAt: null,
    timezone: "UTC",
    endTimezone: null,
    allDay: true,
    bookingStatus: "idea",
    firmness: "flexible",
    destinationId: null,
    ...over,
  });
  const day = (d: string) => new Date(`2027-07-${d}T12:00:00Z`);
  const fly = step("fly", { kind: "flight", startsAt: day("10"), endsAt: day("11") });
  const hotel = step("hotel", { kind: "lodging", startsAt: day("11"), endsAt: day("14"), destinationId: "p" });
  const base = {
    startDate: "2027-07-10",
    endDate: "2027-07-14",
    pace: null,
    steps: [fly, hotel],
    places: [{ id: "p", name: "Lucerne", arriveOn: "2027-07-11", departOn: "2027-07-14" }],
    slots: [],
    travelers: [
      { id: "a", kind: "adult" as const },
      { id: "b", kind: "adult" as const },
      { id: "c", kind: "child" as const },
      { id: "d", kind: "child" as const },
    ],
  };

  it("is quiet when everything fits, counting a night in the air", () => {
    expect(planIssues(base)).toEqual([]);
  });

  it("says which nights lose their bed when a stay moves", () => {
    const moved = { ...hotel, startsAt: day("12"), endsAt: day("15") };
    const issues = planIssues({ ...base, steps: [fly, moved] });
    expect(issues).toContainEqual(expect.stringMatching(/No place to stay on the night of .*11 Jul/));
    expect(issues).toContainEqual(expect.stringContaining("outside the trip dates"));
    expect(issues).toContainEqual(expect.stringContaining("the plan is in Lucerne"));
  });

  it("ignores cancelled steps", () => {
    expect(planIssues({ ...base, steps: [fly, { ...hotel, bookingStatus: "cancelled" }, hotel] })).toEqual([]);
  });

  it("notices a day that is too full for the pace", () => {
    const steps = [fly, hotel, step("museum"), step("boat")];
    expect(planIssues({ ...base, steps, pace: "balanced" })).toEqual([]);
    expect(planIssues({ ...base, steps, pace: "relaxed" })).toHaveLength(1);
  });

  it("checks that both groups have a plan and an adult", () => {
    const slot = (groupOne: string[], two = true) => ({
      onDate: "2027-07-12",
      part: "morning" as const,
      destinationId: "p",
      groupOne,
      options: [
        { title: "Hike", pickedFor: "one" as const },
        { title: "Playground", pickedFor: two ? ("two" as const) : null },
      ],
    });
    const check = (s: ReturnType<typeof slot>) => planIssues({ ...base, slots: [s] }).join(" ");
    expect(check(slot(["a", "c"]))).toBe("");
    expect(check(slot(["a", "b"]))).toContain("no adult");
    expect(check(slot([]))).toContain("choose who is in group 1");
    expect(check(slot(["a", "c"], false))).toContain("only one group");
  });
});

describe("booking order", () => {
  const s = (id: string, over: object) => ({
    id,
    kind: "activity" as const,
    title: id,
    startsAt: new Date("2027-07-12T12:00:00Z"),
    bookingStatus: "needs_booking" as const,
    firmness: "fixed" as const,
    bookingOpensOn: null,
    freeCancelUntil: null,
    ...over,
  });
  it("puts flights and stays first, holds back what isn't on sale, and lists free cancellation", () => {
    const order = bookingOrder(
      [
        s("ticket", {}),
        s("hotel", { kind: "lodging" }),
        s("flight", { kind: "flight" }),
        s("train", { kind: "train", bookingOpensOn: "2027-03-01" }),
        s("extra", { firmness: "optional" }),
        s("booked", { bookingStatus: "booked", freeCancelUntil: "2027-06-01" }),
        s("lapsed", { bookingStatus: "booked", freeCancelUntil: "2026-12-01" }),
      ],
      "2027-01-01",
    );
    expect(nextDecision([s("flight", { kind: "flight" }), s("b", { bookingStatus: "booked" })], order)).toMatchObject({ next: { id: "flight", title: "book flight" }, booked: 1, total: 2 });
    const ids = Object.fromEntries(Object.entries(order).map(([k, v]) => [k, v.map((x) => x.id)]));
    expect(ids).toEqual({ now: ["flight", "hotel", "ticket"], later: ["train"], canWait: ["extra"], cancelBy: ["booked"] });
  });
});

it("writes dates the scrubber leaves alone", () => {
  expect(scrubReferenceText(dateInWords("2027-07-10"))).toBe("10 July 2027");
});
