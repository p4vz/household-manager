import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/core/db/client";
import { searchesLeft, serpSearch } from "@/core/net/serpapi";
import { addDays, householdTimeZone, zonedParts } from "@/core/time/zoned";
import { earnAdvice, type EarnAdvice, type Viewer } from "@/modules/finance/api";
import { partyFor, publishTrip } from "./api";
import { KIND_CATEGORY } from "./card-plan";
import { pricesReady } from "./prices-store";
import { readQuote, searchParams, type FlightQuery } from "./prices";
import { isRoundTrip, bestLeave, calendarParams, calendarRange, homeAirports, hotelSearchUrl, isPartyTotal, readCalendar, readStays, staysParams } from "./quotes";
import { dateInWords, routeNights, routeStops, type PlanBrief, type RoutePrices, type SavedRoute } from "./planning";
import { tripsDestinations, tripsItineraryItems as items, tripsStayOptions, tripsTrips, type ItineraryKind } from "./schema";
import { localDay } from "./ui/format";
import { leaveWindows } from "./when";

/**
 * Looks up real prices for proposed routes and for stays that have no hotel
 * yet. Every number comes from Google through SerpApi; the AI is not
 * involved.
 */

type Party = { adults: number; childAges: number[] };

/** Searches kept for price watches and later checks. Below this, prices wait for someone to ask. */
const AUTO_FLOOR = 120;

export async function canPriceUnasked(): Promise<boolean> {
  if (!(await pricesReady())) return false;
  return ((await searchesLeft()).left ?? 0) >= AUTO_FLOOR;
}

/** "adult" and "child, age 7" back to what a price search takes. A child of unknown age counts as 8. */
export function partyCounts(travelers: string[]): Party {
  return {
    adults: Math.max(1, travelers.filter((t) => t === "adult").length),
    childAges: travelers.filter((t) => t !== "adult").map((t) => Number(/\d+/.exec(t)?.[0] ?? 8)),
  };
}

type FlightPrice = NonNullable<RoutePrices["flight"]>;

/** The total for these dates, after making sure it is for everyone and not per person. */
export async function fareOn(q: FlightQuery): Promise<{ total: number; detail: string; url: string; airline: string; typicalLow: number | null } | { error: string }> {
  const ask = async (query: FlightQuery) => {
    const a = await serpSearch(searchParams(query));
    return "error" in a ? a.error : readQuote(query, a.body);
  };
  const quote = await ask(q);
  if (typeof quote === "string") return { error: quote };
  const people = q.adults + q.childAges.length;
  if (people > 1) {
    const one = await ask({ ...q, adults: 1, childAges: [] });
    if (typeof one === "string") return { error: `A fare came back, but it couldn't be confirmed as the price for all ${people}. ${one}` };
    if (!isPartyTotal(quote.price, one.price, people)) return { error: `The fare found may be per person, so it isn't shown as a total. Look it up on Google Flights.` };
  }
  return { total: quote.price, detail: `${quote.detail}, for ${people === 1 ? "one" : `all ${people}`}`, url: quote.url, airline: quote.detail.replace(/,? ?(nonstop|\d stops?)$/, ""), typicalLow: quote.typicalLow };
}

async function flightFor(route: SavedRoute, brief: PlanBrief, party: Party, today: string): Promise<{ leave: string; flight: FlightPrice | null }> {
  const windows = leaveWindows(brief.when, today);
  const start = bestLeave({ ...route, prices: null }, windows);
  if (!route.legs.some((l) => l.mode === "flight")) return { leave: start, flight: null };
  const home = homeAirports(brief.flyFrom);
  if (!home.length) return { leave: start, flight: { error: "Give your home airports as three-letter codes, such as PHL, to check flights." } };
  if (!isRoundTrip(route)) return { leave: start, flight: { error: "This route isn't a simple round trip by air, so its flights have to be priced by hand." } };

  const nights = routeNights(route);
  const fare = (from: string[], leave: string, nonstop: boolean) =>
    fareOn({ kind: "flight", from, to: [route.airport], depart: leave, return: addDays(leave, nights), maxStops: nonstop ? 0 : null, ...party });
  // Their own date: just price it, nonstop first.
  if (route.leave) {
    let f = await fare(home, route.leave, true);
    if ("error" in f && !brief.nonstop) f = await fare(home, route.leave, false);
    return { leave: route.leave, flight: "error" in f ? f : { total: f.total, detail: f.detail, url: f.url, from: home.join(", "), otherDates: [] } };
  }

  const range = calendarRange(windows, route.suggestedLeave, today);
  const calendar = async (from: string, nonstop: boolean) => {
    const a = await serpSearch(calendarParams({ from, to: route.airport, nights, range, nonstop, ...party }));
    return "error" in a ? { error: a.error, days: [] } : { error: null, days: readCalendar(a.body, windows).map((d) => ({ ...d, from })) };
  };
  let nonstop = true;
  let found = await Promise.all(home.map((from) => calendar(from, true)));
  if (!found.some((f) => f.days.length) && !brief.nonstop) {
    nonstop = false;
    found = [await calendar(home[0], false)];
  }
  const days = found.flatMap((f) => f.days).sort((a, b) => a.price - b.price || a.leave.localeCompare(b.leave));
  if (!days.length) {
    return { leave: start, flight: { error: found.find((f) => f.error)?.error ?? (brief.nonstop ? "No nonstop flights with a price were found in your dates." : "No flights with a price were found in your dates.") } };
  }
  const best = days[0];
  const f = await fare([best.from], best.leave, nonstop);
  if ("error" in f) return { leave: best.leave, flight: f };
  const otherDates = days.filter((d, i) => d.leave !== best.leave && days.findIndex((x) => x.leave === d.leave) === i).slice(0, 3).map(({ leave, price }) => ({ leave, price }));
  return { leave: best.leave, flight: { total: f.total, detail: f.detail, url: f.url, from: best.from, otherDates } };
}

export async function staysFor(place: string, checkIn: string, checkOut: string, party: Party): Promise<RoutePrices["stays"][number]> {
  const a = await serpSearch(staysParams(place, checkIn, checkOut, party));
  if ("error" in a) return a;
  const options = readStays(a.body, place);
  return options.length ? { options, url: hotelSearchUrl(`hotels ${place}`) } : { error: "Google Hotels showed no well-rated places with a price for these dates." };
}

/** Best leaving date and fare, then somewhere to sleep at each stop on those dates. */
export async function priceRoute(route: SavedRoute, brief: PlanBrief, today: string): Promise<RoutePrices> {
  const party = partyCounts(brief.party.travelers);
  const { leave, flight } = await flightFor(route, brief, party, today);
  const stays = await Promise.all(routeStops(route, leave).map((s) => staysFor(`${s.place}, ${s.country}`, s.arriveOn, s.departOn, party)));
  return { checkedOn: today, leave, nights: route.stops.map((s) => s.nights), flight, stays };
}

// ---------------------------------------------------------------------------
// Choosing a hotel for a stay on a trip
// ---------------------------------------------------------------------------

async function openStay(itemId: string) {
  const [step] = await db().select().from(items).where(eq(items.id, itemId));
  if (!step || step.kind !== "lodging" || !step.endsAt) throw new Error("That stay is gone");
  const checkIn = localDay(step.startsAt, step.timezone);
  return { step, checkIn, checkOut: localDay(step.endsAt, step.endTimezone ?? step.timezone) };
}

/** One search. Keeps the answer until the stay's dates change or someone looks again. */
export async function findStays(itemId: string, now = new Date()): Promise<void> {
  const { step, checkIn, checkOut } = await openStay(itemId);
  const today = zonedParts(now, householdTimeZone()).date;
  if (checkIn <= today) throw new Error("This stay has already started");
  const [trip] = await db().select().from(tripsTrips).where(eq(tripsTrips.id, step.tripId));
  const [at] = step.destinationId ? await db().select().from(tripsDestinations).where(eq(tripsDestinations.id, step.destinationId)) : [];
  const place = at ? [at.name, at.country].filter(Boolean).join(", ") : step.title.replace(/^stay in /i, "");
  const found = await staysFor(place, checkIn, checkOut, trip?.planning ? partyCounts(trip.planning.party.travelers) : await partyFor(checkIn));
  const row = { checkedOn: today, checkIn, checkOut, options: "options" in found ? found.options : [], error: "error" in found ? found.error : null };
  await saveStays(itemId, row);
}

export async function saveStays(itemId: string, row: Omit<typeof tripsStayOptions.$inferInsert, "itemId">) {
  await db().insert(tripsStayOptions).values({ itemId, ...row }).onConflictDoUpdate({ target: tripsStayOptions.itemId, set: row });
}

/** Options that still match each stay's dates, by step id. */
export async function stayOptions(tripId: string) {
  const rows = await db().select({ found: tripsStayOptions, step: items }).from(tripsStayOptions).innerJoin(items, eq(items.id, tripsStayOptions.itemId)).where(eq(items.tripId, tripId));
  return new Map(
    rows
      .filter(({ found, step }) => localDay(step.startsAt, step.timezone) === found.checkIn && step.endsAt && localDay(step.endsAt, step.endTimezone ?? step.timezone) === found.checkOut)
      .map(({ found }) => [found.itemId, found]),
  );
}

/** Settles on one: the stay takes its name, price and link. Nothing is booked. */
export async function pickStay(itemId: string, name: string): Promise<void> {
  const { step } = await openStay(itemId);
  const found = (await stayOptions(step.tripId)).get(itemId);
  const option = found?.options.find((o) => o.name === name);
  if (!found || !option) throw new Error("Look for places again, these are out of date");
  const note = `Price seen on Google Hotels, ${dateInWords(found.checkedOn)}${option.taxesIn ? "" : ", before some taxes"}. Look again before booking.`;
  const kept = (step.notes ?? "").split("\n").filter((l) => l && !/not a checked price|Look again before booking/.test(l));
  await db()
    .update(items)
    .set({ title: option.name, cost: option.total, bookingUrl: option.url, bookingStatus: step.bookingStatus === "idea" ? "needs_booking" : step.bookingStatus, notes: [...kept, note].join("\n"), updatedAt: new Date() })
    .where(eq(items.id, itemId));
  await publishTrip(step.tripId);
}

/** Which held card earns the most points on each planned cost, by the cards' own rules. */
export async function bestCards(viewer: Viewer, costs: { ref: string; kind: ItineraryKind; label: string; amount: number }[], today: string): Promise<Map<string, EarnAdvice>> {
  const purchases = costs.flatMap((c) => {
    const cat = KIND_CATEGORY[c.kind];
    return cat && c.amount > 0 ? [{ ref: c.ref, date: today, amount: c.amount, merchant: c.label, ...cat }] : [];
  });
  return purchases.length ? earnAdvice(viewer, purchases, new Date(`${today}T12:00:00Z`)) : new Map();
}
