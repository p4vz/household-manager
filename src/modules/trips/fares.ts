import { z } from "zod";
import { isPartyTotal } from "./quotes";
import { inWindows, nightsRange, type LeaveWindow } from "./when";
import type { PlanBrief, PlanIdea, SavedRoute } from "./planning";

/**
 * Looking for a cheap way to go before a trip exists. Pure code: which
 * airports count, what to ask Google, and what to keep of the answer. A wish
 * that names a place or a part of the world is watched day by day at the
 * airports there; an open one is matched against every deal from the home
 * airports, which is mostly domestic. Prices are only ever Google's.
 */

export type FareTarget = { code: string; name: string };
/**
 * What the wish means for a flight search. `targets`: the places it names.
 * `gateways`: airports in the part of the world it names. Neither: anywhere.
 */
export type FareScope = { targets: FareTarget[]; gateways?: FareTarget[]; note: string };
export const ANYWHERE: FareScope = { targets: [], note: "" };

export const ScopeSchema = z.object({
  targets: z
    .array(z.object({ code: z.string().describe("IATA airport code"), name: z.string().describe("The town or resort it serves") }))
    .describe("Only when the wish names a town, resort, island, small region or one single country: its one to three best airports, those with nonstops from DATA.flyFrom first. Empty when the wish is broad"),
  gateways: z
    .array(z.object({ code: z.string().describe("IATA airport code"), name: z.string().describe("The city it serves") }))
    .describe('When the wish names no single place but does name or clearly mean a part of the world ("a lake in Europe", "the Caribbean"): the up to six airports there nearest to places that suit it, those with nonstops from DATA.flyFrom first. Empty when the wish could lead anywhere'),
  note: z.string().describe('What will be watched, in one short sentence, without dates or home airports, e.g. "Flights to Zurich or Geneva" or "Flights to the lakes and mountains of Europe"'),
});

const code = (s: string) => (/^[A-Z]{3}$/.test(s.trim().toUpperCase()) ? s.trim().toUpperCase() : "");
const airports = (xs: FareTarget[], most: number) => xs.flatMap((t) => (code(t.code) ? [{ code: code(t.code), name: t.name.trim().slice(0, 60) || code(t.code) }] : [])).slice(0, most);
export function checkScope(s: z.infer<typeof ScopeSchema>): FareScope {
  return { targets: airports(s.targets, 3), gateways: airports(s.gateways, 6), note: s.note.trim().slice(0, 200).replace(/\.+$/, "") };
}

/** Changes when the wish does, so it is read again only then. The number goes up when what is read from it changes. */
export const wishKey = (b: PlanBrief) => ["3", b.idea, b.tripType, b.distance, b.flyFrom, b.mustDos, b.avoid].join("|").slice(0, 4000);

/** Options they kept say more than the wish: routes first, then ideas. */
export function keptTargets(ideas: PlanIdea[], routes: SavedRoute[]): FareTarget[] {
  const of = (xs: { mark: string | null; airport: string; name: string }[]) =>
    [...new Map(xs.filter((x) => x.mark === "keep" && x.airport).map((x) => [x.airport, { code: x.airport, name: x.name }])).values()].slice(0, 3);
  const fromRoutes = of(routes.map((r) => ({ mark: r.mark, airport: r.airport, name: r.stops[0]?.place ?? r.title })));
  return fromRoutes.length ? fromRoutes : of(ideas.map((i) => ({ mark: i.mark, airport: i.airport, name: i.where })));
}

/** For a wish that names a part of the world: the airports of the ideas not dropped, which come from pages that were read, then the ones worked out from the wish. */
export function regionTargets(ideas: PlanIdea[], gateways: FareTarget[]): FareTarget[] {
  const names = new Map<string, string[]>();
  for (const i of ideas) if (i.mark !== "drop" && i.airport) names.set(i.airport, [...new Set([...(names.get(i.airport) ?? []), i.where])]);
  return names.size ? [...names].map(([code, where]) => ({ code, name: where.join(" or ").slice(0, 80) })).slice(0, 6) : gateways;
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
type Leg = { from: string; to: string; leave: string; back: string };
/** Google Flights opened on this very flight pair. It opens for one adult, so its price is per person. */
export const flightsPage = (f: Leg) => `https://www.google.com/travel/flights?${new URLSearchParams({ q: `Flights from ${f.from} to ${f.to} on ${f.leave} through ${f.back}`, curr: "USD" })}`;
export const googleFlights = (url: string | undefined, f: Leg) => (url?.startsWith("https://www.google.com/travel/") ? url : flightsPage(f));

/** Deals that fit their dates and length, biggest saving first. */
export function readDeals(body: unknown, b: PlanBrief, windows: LeaveWindow[]): Fare[] {
  const a = DealsAnswer.safeParse(body);
  if (!a.success) return [];
  const nights = nightsRange(b.when);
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
      url: googleFlights(d.data.flight_link, { from: d.data.departure_airport_code, to: d.data.arrival_airport_code, leave: d.data.outbound_date, back: d.data.return_date }),
    };
    const n = nightsAway(f);
    return n >= nights.min && n <= nights.max && inWindows(windows, f.leave) && !(b.nonstop && f.stops) ? [f] : [];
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
