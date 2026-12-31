import { describe, expect, it } from "vitest";
import { readRoute, type SavedRoute } from "@/modules/trips/planning";
import { calendarRange, isPartyTotal, loungeAccess, pricedRoute, pricesFit, reachablePrograms, readCalendar, readStays, routeCosts } from "@/modules/trips/quotes";
import { swissRoute } from "./helpers/swiss-route";

const windows = [{ from: "2027-07-01", to: "2027-07-31" }];
const base = readRoute(swissRoute(), 0);
const hotel = (total: number) => ({ name: `H${total}`, total, taxesIn: true, rating: 4.5, reviews: 10, stars: null, url: "https://h.example" });
const priced: SavedRoute = {
  ...base,
  vetted: { "high mountain railway": { found: "yes", url: "https://www.jungfrau.ch/x", price: 500, priceNote: "2 adults, 1 child." } },
  prices: {
    checkedOn: "2026-12-31",
    leave: "2027-07-10",
    nights: [2, 4],
    flight: { total: 3600, detail: "SWISS, nonstop, for all 4", url: "https://www.google.com/travel/flights", from: "EWR", otherDates: [] },
    stays: [{ options: [hotel(500), hotel(700), hotel(1500)], url: "https://www.google.com/travel/search" }, { error: "None." }],
  },
};

describe("what a route costs", () => {
  it("says everything is a guess until something was checked", () => {
    const c = routeCosts(base);
    expect([c.checked, c.seen]).toEqual([0, 0]);
    expect(c.total).toBe(8000); // the middle of Claude's range
    expect(c.lines.every((l) => l.basis === "guess")).toBe(true);
  });

  it("puts checked and seen prices in place of guesses, with where they came from", () => {
    const c = routeCosts(priced);
    const line = (ref: string) => c.lines.find((l) => l.ref === ref)!;
    expect(line("leg0")).toMatchObject({ amount: 3600, basis: "checked" });
    expect(c.lines.filter((l) => l.kind === "flight")).toHaveLength(1);
    expect(line("stay0")).toMatchObject({ amount: 700, basis: "checked" });
    expect(line("stay1")).toMatchObject({ amount: 1600, basis: "guess" });
    expect(line("key0")).toMatchObject({ amount: 500, basis: "seen", note: "2 adults, 1 child. Seen on jungfrau.ch." });
    expect([c.checked, c.seen]).toEqual([4300, 500]);
    expect(c.total).toBe(c.checked + c.seen + c.guessed);
  });

  it("stops counting prices once the date or nights change", () => {
    expect(pricesFit({ ...priced, leave: "2027-07-12" })).toBe(false);
    expect(pricesFit({ ...priced, stops: [{ ...priced.stops[0], nights: 3 }, priced.stops[1]] })).toBe(false);
    expect(routeCosts(priced, "2027-07-12").checked).toBe(0);
  });

  it("carries checked prices into the trip, paying the round trip once", () => {
    const { route, from } = pricedRoute(priced, "2027-07-10");
    expect(route.legs.map((l) => l.cost)).toEqual([3600, 100, null]);
    expect(route.stops[0].stayPerNight).toBe(350);
    expect(from.leg0).toContain("Google Flights, 31 December 2026");
    expect(from.stay1).toBeUndefined();
  });
});

describe("reading answers", () => {
  it("sorts fares inside the dates, and survives odd ones", () => {
    const body = { prices: [{ outbound_date: "2027-07-05", price: 900 }, { outbound_date: "2027-07-09", price: 700 }, { outbound_date: "2027-08-09", price: 100 }, { outbound_date: "2027-07-10" }] };
    expect(readCalendar(body, windows)).toEqual([{ leave: "2027-07-09", price: 700 }, { leave: "2027-07-05", price: 900 }]);
    expect(readCalendar("no", windows)).toEqual([]);
  });

  it("keeps the search inside 200 days, around the suggested date", () => {
    const wide = [{ from: "2027-01-14", to: "2027-11-26" }];
    const r = calendarRange(wide, "2027-07-10", "2026-12-31");
    expect(r.from <= "2027-07-10" && "2027-07-10" <= r.to).toBe(true);
    expect((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000).toBeLessThan(200);
    expect(calendarRange(windows, "", "2026-12-31")).toEqual(windows[0]);
  });

  it("won't pass off a price per person as the family's", () => {
    expect(isPartyTotal(3600, 950, 4)).toBe(true);
    expect(isPartyTotal(950, 950, 4)).toBe(false);
  });

  it("prefers hotel totals with taxes and skips places without a price", () => {
    const p = (name: string, total_rate: object) => ({ name, link: "http://insecure.example", total_rate, overall_rating: 4.4 });
    const [a, ...rest] = readStays({ properties: [p("A", { extracted_lowest: 400, extracted_after_taxes_fees: 450 }), p("B", {})] }, "Lucerne");
    expect(rest).toEqual([]);
    expect(a).toMatchObject({ name: "A", total: 450, taxesIn: true });
    expect(a.url).toContain("https://www.google.com/travel/search");
  });
});

describe("what held cards can do", () => {
  const cards = [{ name: "Chase Sapphire Reserve", currency: null }, { name: "Everyday cash", currency: "cash back" }];
  it("reaches partner programs through bank points, naming the card", () => {
    const programs = reachablePrograms(cards, []);
    expect(programs.map((p) => p.program)).toEqual(expect.arrayContaining(["chase", "hyatt", "united"]));
    expect(programs.map((p) => p.program)).not.toContain("skymiles");
    expect(programs.find((p) => p.program === "hyatt")!.from[0].cards).toEqual(["Chase Sapphire Reserve"]);
  });
  it("knows which cards open lounges", () => {
    expect(loungeAccess(cards)).toEqual([{ card: "Chase Sapphire Reserve", lounges: "Priority Pass and Chase Sapphire lounges" }]);
  });
});
