import { z } from "zod";
import type { CarQuery, RailQuery } from "./ground";

/**
 * Watching cash prices for flights and hotels. Pure code: what to ask for,
 * how to read an answer, when a price is worth a notification, and how often
 * the free search allowance lets each watch run.
 */

const iso = z.iso.date();
/** One to six airport codes, e.g. "PHL,EWR". */
const airports = z.string().transform((s) => s.toUpperCase().split(/[\s,]+/).filter(Boolean)).pipe(z.array(z.string().regex(/^[A-Z]{3}$/, "Use three-letter airport codes such as PHL")).min(1).max(6));
const party = { adults: z.number().int().min(1).max(9), childAges: z.array(z.number().int().min(0).max(17)).max(8) };

export const FlightQuerySchema = z
  .object({ kind: z.literal("flight"), from: airports, to: airports, depart: iso, return: iso.nullable(), maxStops: z.number().int().min(0).max(2).nullable(), ...party })
  .refine((q) => !q.return || q.return >= q.depart, "The return is before the departure")
  .refine((q) => q.adults + q.childAges.length <= 9, "Google Flights takes up to nine people");
export const HotelQuerySchema = z
  .object({ kind: z.literal("hotel"), hotel: z.string().trim().min(3).max(120), checkIn: iso, checkOut: iso, freeCancellation: z.boolean(), ...party })
  .refine((q) => q.checkOut > q.checkIn, "Check-out has to be after check-in");
export type FlightQuery = z.infer<typeof FlightQuerySchema>;
export type HotelQuery = z.infer<typeof HotelQuerySchema>;
/** Somewhere good to sleep in a place, before a hotel is chosen. */
export type StayQuery = { kind: "stay"; place: string; checkIn: string; checkOut: string; adults: number; childAges: number[] };
export type PriceQuery = FlightQuery | HotelQuery | StayQuery | CarQuery | RailQuery;

export function startsOn(q: PriceQuery): string {
  if (q.kind === "flight") return q.depart;
  if (q.kind === "car") return q.pickUp;
  return q.kind === "rail" ? q.on : q.checkIn;
}

/** The search as SerpApi takes it, without the key. */
export function searchParams(q: FlightQuery | HotelQuery): Record<string, string> {
  const common = { currency: "USD", gl: "us", hl: "en", adults: String(q.adults) };
  if (q.kind === "flight") {
    // Under two flies on a lap. Google only takes counts, not ages.
    const laps = q.childAges.filter((a) => a < 2).length;
    return {
      engine: "google_flights",
      ...common,
      departure_id: q.from.join(","),
      arrival_id: q.to.join(","),
      outbound_date: q.depart,
      ...(q.return ? { type: "1", return_date: q.return } : { type: "2" }),
      ...(q.maxStops == null ? {} : { stops: String(q.maxStops + 1) }),
      children: String(q.childAges.length - laps),
      infants_on_lap: String(laps),
      sort_by: "2",
      deep_search: "true",
    };
  }
  return {
    engine: "google_hotels",
    ...common,
    q: q.hotel,
    check_in_date: q.checkIn,
    check_out_date: q.checkOut,
    children: String(q.childAges.length),
    ...(q.childAges.length ? { children_ages: q.childAges.map((a) => Math.max(1, a)).join(",") } : {}),
    ...(q.freeCancellation ? { free_cancellation: "true" } : {}),
  };
}

export type Quote = { price: number; detail: string; typicalLow: number | null; typicalHigh: number | null; url: string };

const num = z.number().positive();
const FlightSchema = z.object({
  price: num.optional().catch(undefined),
  flights: z.array(z.object({ airline: z.string().optional() })).catch([]),
});
const FlightsAnswer = z.object({
  best_flights: z.array(FlightSchema).catch([]).default([]),
  other_flights: z.array(FlightSchema).catch([]).default([]),
  price_insights: z.object({ typical_price_range: z.tuple([num, num]).optional().catch(undefined) }).optional().catch(undefined),
  search_metadata: z.object({ google_flights_url: z.string().optional() }).optional().catch(undefined),
});
const HotelSchema = z.object({ name: z.string(), total_rate: z.object({ extracted_lowest: num }) });
const HotelsAnswer = z.object({
  name: z.string().optional().catch(undefined),
  total_rate: z.object({ extracted_lowest: num }).optional().catch(undefined),
  properties: z.array(z.unknown()).catch([]).default([]),
});

/** Words that say nothing about which hotel it is. */
const words = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w && !["hotel", "the", "and", "resort", "spa"].includes(w));
/** Same hotel if one name holds every telling word of the other; people often add the town. */
export function sameHotel(asked: string, found: string): boolean {
  const [want, have] = [words(asked), words(found)];
  const inside = (a: string[], b: string[]) => a.length > 0 && a.every((w) => b.includes(w));
  return inside(want, have) || inside(have, want);
}

/** The cheapest match in an answer, or a sentence saying why there is none. */
export function readQuote(q: FlightQuery | HotelQuery, body: unknown): Quote | string {
  if (q.kind === "flight") {
    const a = FlightsAnswer.safeParse(body);
    if (!a.success) return "The answer could not be read.";
    const best = [...a.data.best_flights, ...a.data.other_flights].filter((f) => f.price != null).sort((x, y) => x.price! - y.price!)[0];
    if (!best) return "No flights with a price were found for these dates.";
    const airlines = [...new Set(best.flights.map((f) => f.airline).filter(Boolean))].slice(0, 3).join(", ").slice(0, 100);
    const stops = Math.max(0, best.flights.length - 1);
    const range = a.data.price_insights?.typical_price_range;
    const url = a.data.search_metadata?.google_flights_url;
    return {
      price: Math.round(best.price!),
      detail: [airlines, stops === 0 ? "nonstop" : `${stops} stop${stops > 1 ? "s" : ""}`].filter(Boolean).join(", "),
      typicalLow: range ? Math.round(range[0]) : null,
      typicalHigh: range ? Math.round(range[1]) : null,
      url: url?.startsWith("https://www.google.com/travel/flights") ? url : "https://www.google.com/travel/flights",
    };
  }
  const a = HotelsAnswer.safeParse(body);
  if (!a.success) return "The answer could not be read.";
  // An exact name comes back as one property at the top level, anything else as a list.
  const found = [a.data, ...a.data.properties].flatMap((p) => {
    const h = HotelSchema.safeParse(p);
    return h.success && sameHotel(q.hotel, h.data.name) ? [h.data] : [];
  })[0];
  if (!found) return "Google Hotels has no price for a hotel by that name on these dates. Try its full name with the town.";
  return {
    price: Math.round(found.total_rate.extracted_lowest),
    detail: found.name.slice(0, 100),
    typicalLow: null,
    typicalHigh: null,
    url: `https://www.google.com/travel/search?q=${encodeURIComponent(q.hotel)}`,
  };
}

export type DealReason = "target" | "low" | "drop";
/**
 * Whether today's price is worth interrupting someone for: at or under their
 * own number, under what Google calls typical, or at least a tenth below the
 * usual price seen so far (needs five earlier checks).
 */
export function dealReason(quote: Pick<Quote, "price" | "typicalLow">, target: number | null, earlier: number[]): DealReason | null {
  if (target != null) return quote.price <= target ? "target" : null;
  if (quote.typicalLow != null && quote.price < quote.typicalLow) return "low";
  if (earlier.length >= 5) {
    const sorted = [...earlier].sort((a, b) => a - b);
    if (quote.price <= sorted[Math.floor(sorted.length / 2)] * 0.9) return "drop";
  }
  return null;
}

export const DEAL_TEXT: Record<DealReason, string> = {
  target: "at or below your price",
  low: "below the usual range",
  drop: "well below recent prices",
};

const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** Tell again only after two weeks, or when it fell another 5%. */
export function isNewDeal(price: number, last: { price: number; on: string } | null, today: string): boolean {
  return !last || days(last.on, today) >= 14 || price <= last.price * 0.95;
}

/** Free SerpApi searches a month, less a reserve for "Check now". */
const MONTHLY_CHECKS = 200;

/** Days between checks of one watch so all of them fit in the free allowance. */
export function checkEvery(watches: number): number {
  return Math.max(1, Math.ceil((watches * 31) / MONTHLY_CHECKS));
}

export function isDue(w: { lastTriedOn: string | null }, watches: number, today: string): boolean {
  return !w.lastTriedOn || days(w.lastTriedOn, today) >= checkEvery(watches);
}
