import { z } from "zod";
import { addDays } from "@/core/time/zoned";
import { programsHeld, sourcesFor, PROGRAMS, PROGRAM_IDS, type HeldProgram, type PointsBalance, type ProgramId } from "./points";
import { dateInWords, vetKey, type HotelOption, type PlanRoute, type SavedRoute } from "./planning";
import { inWindows, type LeaveWindow } from "./when";
import type { ItineraryKind } from "./schema";

/**
 * Prices for proposed routes. Pure code. A price is only ever one of three
 * things: checked on Google for the exact dates, seen on a page that is
 * linked, or Claude's guess, and every line says which.
 */

type Party = { adults: number; childAges: number[] };

/** SerpApi's calendar takes at most 200 days. */
const MAX_RANGE = 200;
const dayDiff = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

export function calendarRange(windows: LeaveWindow[], near: string, today: string): LeaveWindow {
  const [from, to] = [windows[0].from, windows.at(-1)!.to];
  if (dayDiff(from, to) < MAX_RANGE) return { from, to };
  // Too wide for one search: the stretch around the date Claude thinks is best.
  const middle = near && inWindows(windows, near) ? near : addDays(today, 120);
  const start = [from, addDays(middle, -MAX_RANGE / 2)].sort()[1];
  return { from: start, to: [to, addDays(start, MAX_RANGE - 1)].sort()[0] };
}

export function calendarParams(q: { from: string; to: string; nights: number; range: LeaveWindow; nonstop: boolean } & Party): Record<string, string> {
  const laps = q.childAges.filter((a) => a < 2).length;
  return {
    engine: "google_flights_calendar",
    currency: "USD",
    gl: "us",
    hl: "en",
    type: "1",
    departure_id: q.from,
    arrival_id: q.to,
    date_range_start: q.range.from,
    date_range_end: q.range.to,
    round_trip_days: String(q.nights),
    stops: q.nonstop ? "1" : "0",
    adults: String(q.adults),
    children: String(q.childAges.length - laps),
    infants_on_lap: String(laps),
  };
}

const num = z.number().positive();
const CalendarAnswer = z.object({ prices: z.array(z.unknown()).catch([]).default([]) });
const CalendarDay = z.object({ outbound_date: z.iso.date(), price: num });

/** Leaving dates with a fare, cheapest first. */
export function readCalendar(body: unknown, windows: LeaveWindow[]): { leave: string; price: number }[] {
  const a = CalendarAnswer.safeParse(body);
  if (!a.success) return [];
  return a.data.prices
    .flatMap((p) => {
      const d = CalendarDay.safeParse(p);
      return d.success && inWindows(windows, d.data.outbound_date) ? [{ leave: d.data.outbound_date, price: Math.round(d.data.price) }] : [];
    })
    .sort((x, y) => x.price - y.price || x.leave.localeCompare(y.leave));
}

/**
 * Google's price is meant to be the total for everyone. SerpApi doesn't say
 * so, so a one-adult search on the same dates settles it: a family's total
 * has to be well above one seat.
 */
export function isPartyTotal(total: number, oneAdult: number, people: number): boolean {
  return people <= 1 || total >= oneAdult * 1.4;
}

export function staysParams(place: string, checkIn: string, checkOut: string, party: Party): Record<string, string> {
  return {
    engine: "google_hotels",
    currency: "USD",
    gl: "us",
    hl: "en",
    q: place,
    check_in_date: checkIn,
    check_out_date: checkOut,
    adults: String(party.adults),
    children: String(party.childAges.length),
    ...(party.childAges.length ? { children_ages: party.childAges.map((a) => Math.max(1, a)).join(",") } : {}),
    rating: "8",
  };
}

const Hotel = z.object({
  name: z.string().min(1),
  link: z.string().optional().catch(undefined),
  total_rate: z.object({ extracted_lowest: num, extracted_after_taxes_fees: num.optional().catch(undefined) }),
  overall_rating: z.number().optional().catch(undefined),
  reviews: z.number().optional().catch(undefined),
  hotel_class: z.string().optional().catch(undefined),
});
const HotelsAnswer = z.object({ properties: z.array(z.unknown()).catch([]).default([]) }).loose();

export const hotelSearchUrl = (what: string) => `https://www.google.com/travel/search?q=${encodeURIComponent(what)}`;

/** Up to five places with a price for the stay, in Google's order. */
export function readStays(body: unknown, place: string): HotelOption[] {
  const a = HotelsAnswer.safeParse(body);
  if (!a.success) return [];
  return [a.data, ...a.data.properties]
    .flatMap((p) => {
      const h = Hotel.safeParse(p);
      if (!h.success) return [];
      const { name, link, total_rate: t, overall_rating, reviews, hotel_class } = h.data;
      return [
        {
          name: name.slice(0, 120),
          total: Math.round(t.extracted_after_taxes_fees ?? t.extracted_lowest),
          taxesIn: t.extracted_after_taxes_fees != null,
          rating: overall_rating ?? null,
          reviews: reviews ?? null,
          stars: hotel_class?.slice(0, 40) ?? null,
          url: link?.startsWith("https://") ? link : hotelSearchUrl(`${name}, ${place}`),
        },
      ];
    })
    .slice(0, 5);
}

const middle = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)];

// ---------------------------------------------------------------------------
// What a route costs
// ---------------------------------------------------------------------------

export type CostLine = {
  /** "leg0", "stay1", "key2", or "rest". */
  ref: string;
  kind: ItineraryKind;
  label: string;
  amount: number;
  basis: "checked" | "seen" | "guess";
  note: string;
  url: string | null;
};

const host = (url: string) => new URL(url).hostname.replace(/^www\./, "");
const sum = (xs: { amount: number }[]) => xs.reduce((s, x) => s + x.amount, 0);

/** Prices belong to one set of dates. After a change they no longer count. */
export function pricesFit(route: Pick<SavedRoute, "stops" | "leave" | "prices">, leave: string | null = route.leave): boolean {
  const p = route.prices;
  return Boolean(p && (!leave || leave === p.leave) && p.nights.join() === route.stops.map((s) => s.nights).join());
}

/** Whether one round trip covers every flight on the route. */
export function isRoundTrip(route: PlanRoute): boolean {
  const flights = route.legs.flatMap((l, i) => (l.mode === "flight" ? [i] : []));
  return Boolean(route.airport) && flights.length === 2 && flights[0] === 0 && flights[1] === route.legs.length - 1 && (!route.airportHome || route.airportHome === route.airport);
}

export function routeCosts(route: SavedRoute, leave: string | null = route.leave): { lines: CostLine[]; total: number; checked: number; seen: number; guessed: number } {
  const prices = pricesFit(route, leave) ? route.prices : null;
  const flight = prices?.flight && "total" in prices.flight ? prices.flight : null;
  const lines: CostLine[] = [];
  const guesses: number[] = [];
  const add = (ref: string, kind: ItineraryKind, label: string, guess: number | null, name: string) => {
    if (guess != null) guesses.push(guess);
    const v = route.vetted?.[vetKey(name)];
    if (v?.price != null && v.url) lines.push({ ref, kind, label, amount: v.price, basis: "seen", note: `${v.priceNote ? `${v.priceNote} ` : ""}Seen on ${host(v.url)}.`, url: v.url });
    else if (guess != null) lines.push({ ref, kind, label, amount: guess, basis: "guess", note: "", url: null });
  };

  if (flight) {
    guesses.push(...route.legs.flatMap((l) => (l.mode === "flight" && l.cost != null ? [l.cost] : [])));
    lines.push({ ref: "leg0", kind: "flight", label: "Flights, round trip", amount: flight.total, basis: "checked", note: `${flight.detail}. Google Flights, ${dateInWords(prices!.checkedOn)}.`, url: flight.url });
  }
  route.legs.forEach((l, i) => {
    if (!(flight && l.mode === "flight")) add(`leg${i}`, l.mode, l.title, l.cost, l.title);
  });
  route.stops.forEach((s, i) => {
    const guess = s.stayPerNight != null ? s.stayPerNight * s.nights : null;
    const found = prices?.stays[i];
    if (found && "options" in found && found.options.length) {
      if (guess != null) guesses.push(guess);
      const all = found.options.map((o) => o.total);
      lines.push({
        ref: `stay${i}`,
        kind: "lodging",
        label: `Stay in ${s.place}`,
        amount: middle(all),
        basis: "checked",
        note: `Middle of ${all.length} well-rated ${all.length === 1 ? "place" : "places"}${found.options.every((o) => o.taxesIn) ? "" : ", before some taxes"}. Google Hotels, ${dateInWords(prices!.checkedOn)}.`,
        url: found.url,
      });
    } else if (guess != null) {
      guesses.push(guess);
      lines.push({ ref: `stay${i}`, kind: "lodging", label: `Stay in ${s.place}`, amount: guess, basis: "guess", note: "", url: null });
    }
  });
  route.keyPoints.forEach((k, i) => add(`key${i}`, "activity", k.title, k.cost, k.title));

  // Claude's range covers everything, so what its own items don't explain is food, local travel and extras.
  const rest = Math.max(0, Math.round((route.costLow + route.costHigh) / 2 - guesses.reduce((s, g) => s + g, 0)));
  if (rest) lines.push({ ref: "rest", kind: "note", label: "Food, getting around and extras", amount: rest, basis: "guess", note: "", url: null });
  const by = (b: CostLine["basis"]) => sum(lines.filter((l) => l.basis === b));
  return { lines, total: sum(lines), checked: by("checked"), seen: by("seen"), guessed: by("guess") };
}

/** The route with its best known costs in place, and where each came from, ready to become a trip. */
export function pricedRoute(route: SavedRoute, leave: string): { route: SavedRoute; from: Record<string, string> } {
  const known = new Map(routeCosts(route, leave).lines.filter((l) => l.basis !== "guess").map((l) => [l.ref, l]));
  const roundTrip = known.get("leg0")?.basis === "checked" && known.get("leg0")!.kind === "flight";
  const from = Object.fromEntries([...known].map(([ref, l]) => [ref, `${l.note} Look again before booking.`]));
  return {
    from,
    route: {
      ...route,
      // The round trip is paid once, with the flight out.
      legs: route.legs.map((l, i) => (roundTrip && i > 0 && l.mode === "flight" ? { ...l, cost: null } : { ...l, cost: known.get(`leg${i}`)?.amount ?? l.cost })),
      stops: route.stops.map((s, i) => ({ ...s, stayPerNight: known.has(`stay${i}`) ? known.get(`stay${i}`)!.amount / s.nights : s.stayPerNight })),
      keyPoints: route.keyPoints.map((k, i) => ({ ...k, cost: known.get(`key${i}`)?.amount ?? k.cost })),
    },
  };
}

/** The leaving date to show first. */
export function bestLeave(route: SavedRoute, windows: LeaveWindow[]): string {
  const suggested = route.suggestedLeave && inWindows(windows, route.suggestedLeave) ? route.suggestedLeave : windows[0].from;
  return route.leave ?? route.prices?.leave ?? suggested;
}

export const homeAirports = (flyFrom: string): string[] => [...new Set(flyFrom.toUpperCase().match(/\b[A-Z]{3}\b/g) ?? [])].slice(0, 3);

// ---------------------------------------------------------------------------
// Points
// ---------------------------------------------------------------------------

/** Every program the household can pay with: its own points, and what bank points turn into. */
export function reachablePrograms(cards: { name: string; currency: string | null }[], balances: PointsBalance[]): { program: ProgramId; label: string; from: HeldProgram[] }[] {
  const held = programsHeld(cards, balances);
  return PROGRAM_IDS.flatMap((program) => {
    const from = held.filter((h) => sourcesFor(program).includes(h.program));
    return from.length ? [{ program, label: PROGRAMS[program].label, from }] : [];
  });
}

/** Lounge networks that come with a held card. Guest limits differ, so the page says to check them. */
export function loungeAccess(cards: { name: string }[]): { card: string; lounges: string }[] {
  const rules: [RegExp, string][] = [
    [/sapphire reserve/i, "Priority Pass and Chase Sapphire lounges"],
    [/venture x/i, "Priority Pass and Capital One lounges"],
    [/amex.*platinum|platinum.*amex|american express.*platinum/i, "Centurion lounges and Priority Pass"],
    [/strata elite|citi prestige/i, "Priority Pass"],
  ];
  return [...new Map(cards.map((c) => [c.name, c])).values()].flatMap((c) => {
    const rule = rules.find(([p]) => p.test(c.name));
    return rule ? [{ card: c.name, lounges: rule[1] }] : [];
  });
}
