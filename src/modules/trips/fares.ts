import { z } from "zod";
import { isPartyTotal } from "./quotes";
import { inWindows, nightsRange, type LeaveWindow } from "./when";
import type { PlanBrief, PlanIdea, SavedRoute } from "./planning";

/**
 * Looking for a cheap way to go before a trip exists. Pure code: which
 * airports count, what to ask Google, and what to keep of the answer. A wish
 * that names a place is watched day by day; a broad one is matched against
 * every deal from the home airports. Prices are only ever Google's.
 */

export type FareTarget = { code: string; name: string };
/** What the wish means for a flight search. No targets: anywhere, or anywhere in `countries`. */
export type FareScope = { targets: FareTarget[]; countries: string[]; note: string };
export const ANYWHERE: FareScope = { targets: [], countries: [], note: "" };

export const ScopeSchema = z.object({
  targets: z
    .array(z.object({ code: z.string().describe("IATA airport code"), name: z.string().describe("The town or resort it serves") }))
    .describe("Only when the wish names a town, resort, island or small region: its one to three best airports, those with nonstops from DATA.flyFrom first. Empty when the wish is broad"),
  countries: z.array(z.string()).describe('When the wish is broad but rules places out, the full English names of the countries that fit, e.g. "Portugal". Empty when anywhere could fit'),
  note: z.string().describe('What will be watched, in one short sentence, e.g. "Flights to Zurich or Geneva" or "Deals to warm beach places in the Caribbean"'),
});

const code = (s: string) => (/^[A-Z]{3}$/.test(s.trim().toUpperCase()) ? s.trim().toUpperCase() : "");
export function checkScope(s: z.infer<typeof ScopeSchema>): FareScope {
  return {
    targets: s.targets.flatMap((t) => (code(t.code) ? [{ code: code(t.code), name: t.name.trim().slice(0, 60) || code(t.code) }] : [])).slice(0, 3),
    countries: s.countries.map((c) => c.trim()).filter(Boolean).slice(0, 40),
    note: s.note.trim().slice(0, 200),
  };
}

/** Changes when the wish does, so it is read again only then. */
export const wishKey = (b: PlanBrief) => [b.idea, b.tripType, b.distance, b.flyFrom, b.mustDos, b.avoid].join("|").slice(0, 4000);

/** Options they kept say more than the wish: routes first, then ideas. */
export function keptTargets(ideas: PlanIdea[], routes: SavedRoute[]): FareTarget[] {
  const of = (xs: { mark: string | null; airport: string; name: string }[]) =>
    [...new Map(xs.filter((x) => x.mark === "keep" && x.airport).map((x) => [x.airport, { code: x.airport, name: x.name }])).values()].slice(0, 3);
  const fromRoutes = of(routes.map((r) => ({ mark: r.mark, airport: r.airport, name: r.stops[0]?.place ?? r.title })));
  return fromRoutes.length ? fromRoutes : of(ideas.map((i) => ({ mark: i.mark, airport: i.airport, name: i.where })));
}

/** Searches one look can take: the search itself, then two to confirm the best fare. */
export const roundCost = (targets: number) => (targets ? 3 : 1) + 2;

/** Which home and destination airports to ask about this time. At most three pairs a look; the rest take turns. */
export function pairsFor(home: string[], targets: FareTarget[], round: number): { from: string; to: FareTarget }[] {
  const all = targets.flatMap((to) => home.map((from) => ({ from, to })));
  return all.length <= 3 ? all : [0, 1, 2].map((i) => all[(round * 3 + i) % all.length]);
}

type Party = { adults: number; childAges: number[] };

/** Every deal from the home airports in one search. */
export function dealsParams(b: PlanBrief, home: string[], windows: LeaveWindow[], party: Party): Record<string, string> {
  const nights = nightsRange(b.when);
  const laps = party.childAges.filter((a) => a < 2).length;
  return {
    engine: "google_flights_deals",
    currency: "USD",
    gl: "us",
    hl: "en",
    departure_id: home.join(","),
    outbound_date: `${windows[0].from},${windows.at(-1)!.to}`,
    trip_length: `${nights.min},${nights.max}`,
    // One stop at most unless they never want one: more than that is no deal with small children.
    stops: b.nonstop ? "1" : "2",
    adults: String(party.adults),
    children: String(party.childAges.length - laps),
    infants_on_lap: String(laps),
    ...(b.maxTravelHours ? { max_duration: String(Math.round(b.maxTravelHours * 60)) } : {}),
  };
}

export type Fare = {
  place: string;
  country: string;
  from: string;
  to: string;
  leave: string;
  back: string;
  /** Total for everyone, whole USD. */
  price: number;
  /** What Google says it usually costs. */
  usual: number | null;
  stops: number | null;
  minutes: number | null;
  airline: string;
  url: string;
};

const num = z.number().positive();
const Deal = z.object({
  name: z.string().min(1),
  country: z.string().catch(""),
  price: num,
  average_price: num.optional().catch(undefined),
  flight_link: z.string().optional().catch(undefined),
  outbound_date: z.iso.date(),
  return_date: z.iso.date(),
  departure_airport_code: z.string().regex(/^[A-Z]{3}$/),
  arrival_airport_code: z.string().regex(/^[A-Z]{3}$/),
  flight_duration: z.number().optional().catch(undefined),
  stops: z.number().optional().catch(undefined),
  airline: z.string().optional().catch(undefined),
});
const DealsAnswer = z.object({ deals: z.array(z.unknown()).catch([]).default([]) });

export const nightsAway = (f: { leave: string; back: string }) => Math.round((Date.parse(f.back) - Date.parse(f.leave)) / 86_400_000);
export const googleFlights = (url: string | undefined) => (url?.startsWith("https://www.google.com/travel/") ? url : "https://www.google.com/travel/flights");

/** Deals that fit their dates, length and part of the world, biggest saving first. */
export function readDeals(body: unknown, b: PlanBrief, scope: FareScope, windows: LeaveWindow[]): Fare[] {
  const a = DealsAnswer.safeParse(body);
  if (!a.success) return [];
  const nights = nightsRange(b.when);
  const wanted = scope.countries.map((c) => c.toLowerCase());
  const fares = a.data.deals.flatMap((x): Fare[] => {
    const d = Deal.safeParse(x);
    if (!d.success) return [];
    const f: Fare = {
      place: d.data.name.slice(0, 80),
      country: d.data.country.slice(0, 60),
      from: d.data.departure_airport_code,
      to: d.data.arrival_airport_code,
      leave: d.data.outbound_date,
      back: d.data.return_date,
      price: Math.round(d.data.price),
      usual: d.data.average_price ? Math.round(d.data.average_price) : null,
      stops: d.data.stops ?? null,
      minutes: d.data.flight_duration ?? null,
      airline: d.data.airline?.slice(0, 60) ?? "",
      url: googleFlights(d.data.flight_link),
    };
    const n = nightsAway(f);
    const place = wanted.length === 0 || wanted.includes(f.country.toLowerCase()) || wanted.includes(f.place.toLowerCase());
    return place && n >= nights.min && n <= nights.max && inWindows(windows, f.leave) && !(b.nonstop && f.stops) ? [f] : [];
  });
  return fares.sort((x, y) => saving(y) - saving(x) || x.price - y.price).slice(0, 20);
}

/** Share off the usual price, 0 when unknown. */
export const saving = (f: { price: number; usual: number | null }) => (f.usual && f.usual > f.price ? (f.usual - f.price) / f.usual : 0);

/** Whether the usual and current price are both for everyone: a one-adult search settles it. */
export const isForAll = isPartyTotal;

export type FareReason = "limit" | "low" | "drop";
export const FARE_TEXT: Record<FareReason, string> = { limit: "within what you'd pay", low: "well below the usual price", drop: "well below recent fares" };

/**
 * Whether a fare is worth a phone notification. Their own limit decides when
 * there is one. Otherwise it has to be a fifth under Google's usual price,
 * under Google's usual range, or a tenth under the middle of earlier looks.
 */
export function fareReason(f: { price: number; usual: number | null; typicalLow?: number | null }, limit: number | null, earlier: number[]): FareReason | null {
  if (limit != null) return f.price <= limit ? "limit" : null;
  if (saving(f) >= 0.2 || (f.typicalLow != null && f.price < f.typicalLow)) return "low";
  if (earlier.length >= 5) {
    const sorted = [...earlier].sort((a, b) => a - b);
    if (f.price <= sorted[Math.floor(sorted.length / 2)] * 0.9) return "drop";
  }
  return null;
}

type Judged = { price: number; usual: number | null; stops: number | null; fit: "good" | "ok" | "poor" | null };
/** Best first: how well it suits them, nonstop before one stop, then the saving, then the price. */
export function byWorth(a: Judged, b: Judged): number {
  const fit = (x: Judged) => ({ good: 0, ok: 1, poor: 3 })[x.fit ?? "ok"];
  return fit(a) - fit(b) || Number(Boolean(a.stops)) - Number(Boolean(b.stops)) || saving(b) - saving(a) || a.price - b.price;
}
