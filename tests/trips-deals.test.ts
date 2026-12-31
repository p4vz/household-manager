import { describe, expect, it } from "vitest";
import { dealStage, wantedWatches, watchKey, type AutoStep } from "@/modules/trips/auto";
import { byWorth, checkScope, dealsParams, fareReason, pairsFor, readDeals, regionTargets } from "@/modules/trips/fares";
import { omioPage, readCars, readOmioIds, readRail } from "@/modules/trips/ground";
import type { PlanBrief, PlanIdea } from "@/modules/trips/planning";
import { spokenDate, spokenNumber, spokenValue } from "@/modules/trips/spoken";
import { labelPeople, maskNames } from "@/modules/trips/tastes";
import { ANY_TIME } from "@/modules/trips/when";

const brief: PlanBrief = {
  idea: "Somewhere warm", tripType: "either", when: { ...ANY_TIME, mode: "months", months: ["2027-06"], days: 8, daysPlusMinus: 1 }, flyFrom: "PHL, EWR", distance: "any", priority: "balance", bases: null, nonstop: false, budget: null, pace: "balanced", split: "sometimes", maxTravelHours: 12, stays: null, mustDos: null, avoid: null, party: { travelers: ["adult", "adult", "child, age 7", "child, age 3"], glutenFree: true },
};
const windows = [{ from: "2027-06-01", to: "2027-06-30" }];
const party = { adults: 2, childAges: [7, 3] };
const deal = { name: "Lisbon", country: "Portugal", price: 2400, average_price: 3600, outbound_date: "2027-06-08", return_date: "2027-06-15", departure_airport_code: "EWR", arrival_airport_code: "LIS", stops: 0, flight_link: "https://www.google.com/travel/flights?x" };

describe("fares", () => {
  it("asks for every deal from the home airports at once", () => {
    expect(dealsParams(brief, ["PHL", "EWR"], windows, party)).toMatchObject({ departure_id: "PHL,EWR", outbound_date: "2027-06-01,2027-06-30", trip_length: "6,8", stops: "2", adults: "2", children: "2", max_duration: "720" });
  });
  it("keeps deals that fit the dates and the length", () => {
    const body = { deals: [{ ...deal, price: 3500 }, deal, { ...deal, return_date: "2027-06-29" }, { ...deal, outbound_date: "2027-07-08" }, { nonsense: 1 }] };
    expect(readDeals(body, brief, windows).map((f) => f.price)).toEqual([2400, 3500]);
    expect(readDeals({ deals: [{ ...deal, stops: 1 }] }, { ...brief, nonstop: true }, windows)).toEqual([]);
    expect(readDeals("junk", brief, windows)).toEqual([]);
  });
  it("tells about a fare within their limit, or well below usual when there is none", () => {
    expect(fareReason({ price: 2400, usual: 3600 }, 2000, [])).toBeNull();
    expect(fareReason({ price: 1900, usual: null }, 2000, [])).toBe("limit");
    expect(fareReason({ price: 2400, usual: 3600 }, null, [])).toBe("low");
    expect(fareReason({ price: 2400, usual: 2500 }, null, [3000, 3000, 3000, 3000, 3000])).toBe("drop");
    expect(fareReason({ price: 2900, usual: null }, null, [3000, 3000, 3000, 3000, 3000])).toBeNull();
  });
  it("puts a good fit before a bigger saving, and takes turns with many airports", () => {
    const f = (fit: "good" | "poor", price: number) => ({ fit, price, usual: 4000, stops: 0 });
    expect([f("poor", 900), f("good", 3000)].sort(byWorth)[0].fit).toBe("good");
    const to = ["ZRH", "GVA"].map((code) => ({ code, name: code }));
    const seen = [0, 1].flatMap((r) => pairsFor(["PHL", "EWR", "JFK"], to, r)).map((p) => p.from + p.to.code);
    expect(new Set(seen).size).toBe(6);
  });
  it("looks where the ideas are once there are some, except the dropped ones", () => {
    const idea = (airport: string, where: string, mark: "drop" | null = null) => ({ airport, where, mark }) as PlanIdea;
    const gateways = [{ code: "ZRH", name: "Zurich" }];
    expect(regionTargets([], gateways)).toBe(gateways);
    expect(regionTargets([idea("MUC", "Tirol"), idea("GVA", "Annecy", "drop"), idea("MUC", "Bavaria"), idea("", "By car")], gateways)).toEqual([{ code: "MUC", name: "Tirol or Bavaria" }]);
  });
  it("drops airport codes that aren't codes", () => {
    expect(checkScope({ targets: [{ code: "zrh", name: "Zurich" }, { code: "Zurich", name: "x" }], gateways: [{ code: "gva", name: "" }], note: "n." })).toEqual({ targets: [{ code: "ZRH", name: "Zurich" }], gateways: [{ code: "GVA", name: "GVA" }], note: "n" });
  });
});

describe("what a trip watches next", () => {
  const step = (id: string, kind: AutoStep["kind"], from: string, to: string | null, bookingStatus: AutoStep["bookingStatus"] = "needs_booking", destinationId: string | null = null): AutoStep => ({ id, kind, title: id, from, to, bookingStatus, destinationId });
  const places = [
    { id: "z", name: "Zurich", country: "Switzerland", arriveOn: "2027-07-02", departOn: "2027-07-05" },
    { id: "l", name: "Lugano", country: "Switzerland", arriveOn: "2027-07-05", departOn: "2027-07-09" },
  ];
  const steps = (flights: AutoStep["bookingStatus"], stays: AutoStep["bookingStatus"]) => [
    step("out", "flight", "2027-07-01", "2027-07-02", flights),
    step("s1", "lodging", "2027-07-02", "2027-07-05", stays, "z"),
    step("t", "train", "2027-07-05", null, "idea"),
    step("s2", "lodging", "2027-07-05", "2027-07-09", stays, "l"),
    step("d", "drive", "2027-07-06", null, "idea"),
    step("home", "flight", "2027-07-09", null, flights),
  ];
  const fly = { from: ["PHL"], to: "ZRH", nonstop: true, maxFare: 4000 };
  const wanted = (s: AutoStep[], f: typeof fly | null = fly) => wantedWatches(s, places, f, party, "2027-07-09", "2027-01-01");

  it("goes flights, stays, then cars and trains", () => {
    expect(dealStage(steps("needs_booking", "needs_booking"))).toBe("flights");
    expect(wanted(steps("needs_booking", "needs_booking"))).toEqual([{ itemId: "out", target: 4000, query: { kind: "flight", from: ["PHL"], to: ["ZRH"], depart: "2027-07-01", return: "2027-07-09", maxStops: 0, ...party } }]);
    expect(wanted(steps("needs_booking", "needs_booking"), null)).toEqual([]);

    expect(wanted(steps("booked", "needs_booking")).map((w) => w.query)).toMatchObject([{ kind: "stay", place: "Zurich, Switzerland", checkIn: "2027-07-02" }, { kind: "stay", place: "Lugano, Switzerland" }]);

    expect(wanted(steps("booked", "confirmed")).map((w) => w.query)).toMatchObject([{ kind: "car", place: "Lugano, Switzerland", pickUp: "2027-07-06", dropOff: "2027-07-09" }, { kind: "rail", from: "Zurich", to: "Lugano", on: "2027-07-05" }]);
    expect(dealStage(steps("booked", "confirmed").map((s) => ({ ...s, bookingStatus: "booked" })))).toBe("done");
  });
  it("needs no rental for a family that drove from home", () => {
    expect(wanted([step("d", "drive", "2027-07-01", null, "idea")])).toEqual([]);
  });
  it("knows the same search in another order of fields", () => {
    expect(watchKey({ kind: "rail", from: "a", to: "b", on: "2027-07-05", ...party })).toBe(watchKey({ childAges: [], adults: 1, on: "2027-07-05", to: "b", from: "a", kind: "rail" }));
  });
});

describe("cars and trains", () => {
  const car = { kind: "car" as const, place: "Lugano", pickUp: "2027-07-06", dropOff: "2027-07-09", ...party };
  it("takes the cheapest car everyone fits in, and prefers free cancellation when it is close", () => {
    const c = (name: string, seats: number, extracted_price: number, free: boolean) => ({ name, seats, supplier: "Hertz", extracted_price, deals: [{ link: "https://www.skyscanner.com/x", free_cancellation: free }] });
    expect(readCars({ cars: [c("Tiny", 2, 50, true), c("Golf", 5, 200, false), c("Octavia", 5, 210, true)] }, car)).toMatchObject({ price: 210, detail: "Octavia, 5 seats, Hertz, free cancellation" });
    expect(readCars({ cars: [c("Tiny", 2, 50, true)] }, car)).toContain("4 seats");
  });
  it("finds Omio's town ids in its page", () => {
    const key = Buffer.from("connection_page.com.train.376217.376946").toString("base64");
    expect(readOmioIds(`<meta name="goeuro-page-semantic-key" content="${key}"/>`)).toEqual({ from: "376217", to: "376946" });
    expect(readOmioIds(`"departure_fk":"376217","arrival_fk":376946`)).toEqual({ from: "376217", to: "376946" });
    expect(readOmioIds("<html></html>")).toBeNull();
    expect(omioPage("St. Gallen", "Zürich")).toBe("https://www.omio.com/trains/st-gallen/zurich");
  });
  it("skips a cheap crawl in favour of a sensible train", () => {
    const j = (price: number, total_duration: number) => ({ company: "SBB", price, total_duration, departure_station: { time: "2027-07-05 09:33" } });
    const q = { kind: "rail" as const, from: "Zurich", to: "Lugano", on: "2027-07-05", ...party };
    expect(readRail({ trains: [j(60, 600), j(120, 130)] }, q)).toMatchObject({ price: 120, detail: "SBB, leaves 09:33, 2 h 10 min, direct" });
    expect(readRail({}, q)).toContain("No trains");
  });
});

describe("speaking into a box", () => {
  it("understands numbers and dates", () => {
    expect(["$15,000", "fifteen thousand", "15 thousand", "about ten days", "two hundred and fifty", "no idea"].map(spokenNumber)).toEqual([15000, 15000, 15000, 10, 250, null]);
    expect(spokenDate("July 10th", "2027-01-01")).toBe("2027-07-10");
    expect(spokenDate("the 3rd of January", "2027-02-01")).toBe("2028-01-03");
    expect(spokenDate("February 30", "2027-01-01")).toBeNull();
  });
  it("adds to text and replaces numbers", () => {
    expect(spokenValue("text", "a lake", "a train", "2027-01-01")).toBe("a lake, a train");
    expect(spokenValue("number", "5", "seven", "2027-01-01")).toBe("7");
  });
});

it("takes travellers' names out of what they typed", () => {
  const people = labelPeople([{ id: "1", name: "Ann", kind: "adult", age: null }, { id: "2", name: "Bo Lee", kind: "adult", age: null }, { id: "3", name: "Mia", kind: "child", age: 3 }]);
  expect(maskNames("Ann hikes with Bo Lee; mia naps. Annual pass", people)).toBe("adult 1 hikes with adult 2; child, age 3 naps. Annual pass");
});
