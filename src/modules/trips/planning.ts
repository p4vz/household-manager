import { z } from "zod";
import { addDays } from "@/core/time/zoned";
import type { BookingStatus, DayPart, Firmness, ItineraryKind, Pace, PartyProfile, Split } from "./schema";
import { ANY_TIME, nightsRange, type WhenDials } from "./when";
import { localDay, nightsBetween, tripDays, zonedToUtc } from "./ui/format";

/**
 * The planning rules, as pure code: checking proposed routes, turning a
 * chosen route into dated steps and open time, spotting what a change
 * breaks, and the order to book things in.
 */

// ---------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------

export const TRIP_TYPES = ["explore", "resort", "either"] as const;

export const DISTANCES = ["any", "drive", "short_flight", "long_flight"] as const;
export const PRIORITIES = ["balance", "price", "easy_travel", "weather", "points"] as const;

/** Every dial is optional and has a default. */
export type PlanBrief = {
  idea: string;
  tripType: (typeof TRIP_TYPES)[number];
  when: WhenDials;
  flyFrom: string;
  distance: (typeof DISTANCES)[number];
  priority: (typeof PRIORITIES)[number];
  /** Places to sleep. Null: whatever suits. */
  bases: number | null;
  nonstop: boolean;
  budget: number | null;
  pace: Pace;
  split: Split;
  maxTravelHours: number | null;
  stays: string | null;
  mustDos: string | null;
  avoid: string | null;
  party: PartyProfile;
};

/** Requests saved before dates became loose had a first day, a last day and a fixed number of nights. */
type OldBrief = Omit<PlanBrief, "when" | "distance" | "priority" | "bases" | "nonstop"> & { earliest: string; latest: string; nights: number };

export function readBrief(b: PlanBrief | OldBrief): PlanBrief {
  if ("when" in b) return b;
  const { earliest, latest, nights, ...rest } = b;
  const slack = Math.max(0, nightsBetween(earliest, latest) - nights);
  const plusMinus = Math.ceil(slack / 2);
  return {
    ...rest,
    when: { ...ANY_TIME, mode: "around", around: addDays(earliest, Math.floor(slack / 2)), plusMinus, days: nights + 1, daysPlusMinus: 0 },
    distance: "any",
    priority: "balance",
    bases: null,
    nonstop: false,
  };
}

/** "10 July 2027": the scrubber would take an ISO date for an account number. */
export function dateInWords(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

// ---------------------------------------------------------------------------
// Ideas: the wide end of the funnel
// ---------------------------------------------------------------------------

export const IdeasSchema = z.object({
  ideas: z.array(
    z.object({
      title: z.string().describe("Short and concrete, e.g. \"Lakes and mountain trains in Switzerland\""),
      where: z.string().describe("Region and country"),
      style: z.enum(["explore", "resort", "mix"]),
      summary: z.string().describe("Two sentences on what the days would be like"),
      highlights: z.array(z.string()).describe("Three key points to build around"),
      tradeOff: z.string(),
      bestTime: z.string().describe("When in their window it is best, and why, in one sentence"),
      suggestedLeave: z.string().describe("A good leaving date inside their window, YYYY-MM-DD"),
      days: z.number().int().describe("Days away that suit it, counting both travel days"),
      travelHours: z.number().describe("Door to door, one way"),
      costLow: z.number().describe("USD, the whole family, everything included"),
      costHigh: z.number(),
      airport: z.string().describe("IATA code of the airport to fly into, or an empty string when driving"),
      glutenFree: z.string().describe("How a coeliac traveller would manage, or an empty string"),
    }),
  ),
});

/** Kept options stay in the next round; dropped ones tell Claude what not to repeat. */
export type Mark = "keep" | "drop" | null;
export type PlanIdea = z.infer<typeof IdeasSchema>["ideas"][number] & { id: string; mark: Mark };

const airport = (s: string | undefined) => (s && /^[A-Z]{3}$/.test(s.trim().toUpperCase()) ? s.trim().toUpperCase() : "");
const isoDay = (s: string | undefined) => (s && z.iso.date().safeParse(s).success ? s : "");

export function checkIdeas(ideas: z.infer<typeof IdeasSchema>["ideas"]): Omit<PlanIdea, "id" | "mark">[] {
  return ideas
    .filter((i) => i.title.trim() && i.where.trim())
    .map((i) => ({
      ...i,
      days: Math.max(1, i.days),
      highlights: i.highlights.slice(0, 4),
      travelHours: Math.max(0, i.travelHours),
      costLow: Math.max(0, Math.round(Math.min(i.costLow, i.costHigh))),
      costHigh: Math.max(0, Math.round(Math.max(i.costLow, i.costHigh))),
      airport: airport(i.airport),
      suggestedLeave: isoDay(i.suggestedLeave),
    }))
    .slice(0, 8);
}

// ---------------------------------------------------------------------------
// Proposed routes
// ---------------------------------------------------------------------------

const LEG_MODES = ["flight", "train", "drive", "ferry"] as const;

export const RoutesSchema = z.object({
  routes: z.array(
    z.object({
      title: z.string(),
      summary: z.string(),
      tradeOff: z.string().describe("The main reason not to choose this route"),
      airport: z.string().describe("IATA code of the airport they fly into, or an empty string when driving"),
      suggestedLeave: z.string().describe("A good leaving date inside their window, YYYY-MM-DD"),
      whyThen: z.string().describe("Why that date: price, crowds, weather or opening times. One sentence"),
      arrivalDay: z.number().int().describe("0 if they reach the first stop on the day they leave home, 1 after an overnight journey"),
      costLow: z.number().describe("USD, the whole family, everything included"),
      costHigh: z.number(),
      stops: z.array(
        z.object({
          place: z.string().describe("Town, city or resort name only, without the country"),
          country: z.string().describe('Full English name, e.g. "Switzerland", "United States"'),
          nights: z.number().int(),
          why: z.string(),
          stayIdea: z.string().describe("What kind of place to stay in, or the resort"),
          stayPerNight: z.number().nullable().describe("USD for the family per night, estimated"),
          glutenFree: z.string().describe("How a coeliac traveller would manage here, or an empty string"),
        }),
      ),
      legs: z
        .array(z.object({ mode: z.enum(LEG_MODES), title: z.string(), hours: z.number(), cost: z.number().nullable(), note: z.string() }))
        .describe("One leg into each stop in order, then one leg home, so always one more leg than stops"),
      keyPoints: z
        .array(
          z.object({
            title: z.string(),
            day: z.number().int().describe("Days after leaving home; the departure day is 0"),
            part: z.enum(["morning", "afternoon", "day", "evening"]),
            firmness: z.enum(["fixed", "flexible", "optional"]),
            bookAhead: z.boolean(),
            cost: z.number().nullable().describe("USD for the family, estimated"),
            note: z.string(),
          }),
        )
        .describe("Only activities worth fixing in advance. Not flights, stays or transfers."),
    }),
  ),
});

export type PlanRoute = z.infer<typeof RoutesSchema>["routes"][number];
export type SavedRoute = PlanRoute & { id: string; mark: Mark };

/** Routes saved before the funnel have no id, mark, airport or suggested date. */
export function readRoute(r: PlanRoute | SavedRoute, i: number): SavedRoute {
  return { ...{ id: String(i), mark: null, airport: "", suggestedLeave: "", whyThen: "" }, ...r };
}

const positive = (n: number | null): number | null => (n != null && Number.isFinite(n) && n > 0 ? Math.round(n) : null);

export function routeNights(r: PlanRoute): number {
  return r.arrivalDay + r.stops.reduce((s, x) => s + x.nights, 0);
}

export function routeTravelHours(r: PlanRoute): number {
  return Math.round(r.legs.reduce((s, l) => s + l.hours, 0) * 10) / 10;
}

/**
 * Keeps only routes that hang together: real stops, a leg into each and one
 * home. Key points on travel days or outside the trip are dropped rather
 * than guessed at. The length is a wish: routes that meet it win, but if
 * none does, the nearest ones are shown rather than nothing.
 */
export function checkRoutes(routes: PlanRoute[], length: { min: number; max: number }): PlanRoute[] {
  const off = (r: PlanRoute) => Math.max(length.min - routeNights(r), routeNights(r) - length.max, 0);
  const sound = routes
    .map((r): PlanRoute => {
      const arrivalDay = r.arrivalDay >= 1 ? 1 : 0;
      const stops = r.stops.filter((s) => s.place.trim() && s.nights > 0).map((s) => ({ ...s, stayPerNight: positive(s.stayPerNight) }));
      const last = arrivalDay + stops.reduce((n, s) => n + s.nights, 0);
      return {
        ...r,
        arrivalDay,
        airport: airport(r.airport),
        suggestedLeave: isoDay(r.suggestedLeave),
        stops,
        costLow: Math.max(0, Math.round(Math.min(r.costLow, r.costHigh))),
        costHigh: Math.max(0, Math.round(Math.max(r.costLow, r.costHigh))),
        legs: r.legs.map((l) => ({ ...l, hours: Math.max(0, l.hours), cost: positive(l.cost) })),
        keyPoints: r.keyPoints.filter((k) => k.day >= arrivalDay && k.day < last).map((k) => ({ ...k, cost: positive(k.cost) })),
      };
    })
    .filter((r) => r.stops.length > 0 && r.legs.length === r.stops.length + 1);
  const best = Math.min(...sound.map(off));
  return sound.filter((r) => off(r) === best).slice(0, 4);
}

/**
 * The same route with a different number of nights in each place. Key
 * points move with the place they are in; ones that no longer fit go.
 */
export function withNights(route: PlanRoute, nights: number[]): PlanRoute {
  const stops = route.stops.map((s, i) => ({ ...s, nights: Math.min(30, Math.max(1, Math.round(nights[i] ?? s.nights))) }));
  const starts = (list: { nights: number }[]) => list.map((_, i) => route.arrivalDay + list.slice(0, i).reduce((n, s) => n + s.nights, 0));
  const [before, after] = [starts(route.stops), starts(stops)];
  return {
    ...route,
    stops,
    keyPoints: route.keyPoints.flatMap((k) => {
      const at = before.findLastIndex((d) => d <= k.day);
      const into = k.day - before[at];
      return at >= 0 && into < stops[at].nights ? [{ ...k, day: after[at] + into }] : [];
    }),
  };
}

// ---------------------------------------------------------------------------
// Chosen route -> dated steps and open time
// ---------------------------------------------------------------------------

export type PlannedStop = { place: string; country: string; arriveOn: string; departOn: string };
export type PlannedStep = {
  /** Index into the stops, or null for the journeys. */
  stop: number | null;
  kind: ItineraryKind;
  title: string;
  startOn: string;
  endOn: string | null;
  firmness: Firmness;
  bookingStatus: BookingStatus;
  cost: number | null;
  notes: string;
};
export type PlannedSlot = { stop: number; date: string; part: DayPart };

export function routeStops(route: PlanRoute, startDate: string): PlannedStop[] {
  let day = route.arrivalDay;
  return route.stops.map((s) => {
    const arriveOn = addDays(startDate, day);
    day += s.nights;
    return { place: s.place.trim(), country: s.country.trim(), arriveOn, departOn: addDays(startDate, day) };
  });
}

const ESTIMATE = "The cost is an estimate. Check the real price before booking.";
const joinNotes = (...parts: (string | null | false)[]) => parts.filter((p): p is string => Boolean(p && p.trim())).join("\n");

export function routeSteps(route: PlanRoute, startDate: string): PlannedStep[] {
  const stops = routeStops(route, startDate);
  const steps: PlannedStep[] = [];
  route.legs.forEach((leg, i) => {
    const home = i === stops.length;
    const startOn = i === 0 ? startDate : home ? stops[i - 1].departOn : stops[i].arriveOn;
    steps.push({
      stop: null,
      kind: leg.mode,
      title: leg.title,
      startOn,
      endOn: i === 0 && stops[0].arriveOn !== startDate ? stops[0].arriveOn : null,
      firmness: leg.mode === "flight" ? "fixed" : "flexible",
      bookingStatus: leg.mode === "flight" ? "needs_booking" : "idea",
      cost: leg.cost,
      notes: joinNotes(leg.note, leg.hours > 0 && `About ${leg.hours} h.`, leg.cost != null && ESTIMATE),
    });
  });
  route.stops.forEach((s, i) => {
    const cost = s.stayPerNight != null ? s.stayPerNight * s.nights : null;
    steps.push({
      stop: i,
      kind: "lodging",
      title: `Stay in ${stops[i].place}`,
      startOn: stops[i].arriveOn,
      endOn: stops[i].departOn,
      firmness: "fixed",
      bookingStatus: "needs_booking",
      cost,
      notes: joinNotes(s.stayIdea, s.glutenFree && `Gluten-free: ${s.glutenFree}`, cost != null && ESTIMATE),
    });
  });
  for (const k of route.keyPoints) {
    const on = addDays(startDate, k.day);
    steps.push({
      stop: stopOn(stops, on),
      kind: "activity",
      title: k.title,
      startOn: on,
      endOn: null,
      firmness: k.firmness,
      bookingStatus: k.bookAhead ? "needs_booking" : "idea",
      cost: k.cost,
      notes: joinNotes(k.note, k.cost != null && ESTIMATE),
    });
  }
  return steps;
}

/** The stop they wake up in on a date; on a moving day, the new one. */
function stopOn(stops: PlannedStop[], on: string): number | null {
  for (let i = stops.length - 1; i >= 0; i--) if (stops[i].arriveOn <= on && on <= stops[i].departOn) return i;
  return null;
}

/**
 * Time left open: the afternoon of a day they arrive somewhere, and the
 * whole of the days in between, minus whatever a key point takes. A relaxed
 * trip gets one open stretch a day; otherwise mornings and afternoons are
 * separate, so a tired afternoon doesn't undo the morning.
 */
export function routeSlots(route: PlanRoute, startDate: string, pace: Pace): PlannedSlot[] {
  const slots: PlannedSlot[] = [];
  routeStops(route, startDate).forEach((stop, i) => {
    for (let on = stop.arriveOn; on < stop.departOn; on = addDays(on, 1)) {
      const taken = new Set(route.keyPoints.filter((k) => addDays(startDate, k.day) === on).map((k) => k.part));
      if (taken.has("day")) continue;
      if (on === stop.arriveOn) {
        if (!taken.has("afternoon")) slots.push({ stop: i, date: on, part: "afternoon" });
        continue;
      }
      if (pace === "relaxed" && !taken.has("morning") && !taken.has("afternoon")) {
        slots.push({ stop: i, date: on, part: "day" });
        continue;
      }
      for (const part of ["morning", "afternoon"] as const) if (!taken.has(part)) slots.push({ stop: i, date: on, part });
    }
  });
  return slots;
}

/** Noon in the place's own zone, so the step lands on the right day there. */
export function noonOn(date: string, timeZone: string | null): Date {
  return zonedToUtc(`${date}T12:00`, timeZone);
}

// ---------------------------------------------------------------------------
// What doesn't fit
// ---------------------------------------------------------------------------

export type CheckStep = {
  id: string;
  kind: ItineraryKind;
  title: string;
  startsAt: Date;
  endsAt: Date | null;
  timezone: string | null;
  endTimezone: string | null;
  allDay: boolean;
  bookingStatus: BookingStatus;
  firmness: Firmness;
  destinationId: string | null;
};
export type CheckPlace = { id: string; name: string; arriveOn: string | null; departOn: string | null };
export type CheckSlot = { onDate: string; part: DayPart; destinationId: string | null; groupOne: string[]; options: { title: string; pickedFor: "all" | "one" | "two" | null }[] };
export type CheckTraveler = { id: string; kind: "adult" | "child" };

const TRANSPORT: ReadonlySet<ItineraryKind> = new Set(["flight", "train", "drive", "ferry"]);
const shortDay = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

const startDay = (s: CheckStep) => localDay(s.startsAt, s.timezone);
const endDay = (s: CheckStep) => (s.endsAt ? localDay(s.endsAt, s.endTimezone ?? s.timezone) : startDay(s));

/** Main activities a day before it stops being the pace that was asked for. */
const DAILY_LIMIT: Record<Pace, number> = { relaxed: 1, balanced: 2, full: 3 };

/** Everything in the plan that no longer fits together, in plain sentences. */
export function planIssues(input: {
  startDate: string;
  endDate: string;
  pace: Pace | null;
  steps: CheckStep[];
  places: CheckPlace[];
  slots: CheckSlot[];
  travelers: CheckTraveler[];
}): string[] {
  const steps = input.steps.filter((s) => s.bookingStatus !== "cancelled" && s.kind !== "note");
  const issues: string[] = [];

  for (const s of steps) {
    if (startDay(s) < input.startDate || endDay(s) > input.endDate) issues.push(`"${s.title}" is outside the trip dates.`);
  }

  // Nights without a bed. A night spent travelling counts as covered.
  const stays = steps.filter((s) => s.kind === "lodging");
  if (stays.length) {
    const overnight = steps.filter((s) => TRANSPORT.has(s.kind) && endDay(s) > startDay(s));
    const bare = tripDays(input.startDate, input.endDate)
      .slice(0, -1)
      .filter((d) => ![...stays, ...overnight].some((s) => startDay(s) <= d && d < endDay(s)));
    if (bare.length) issues.push(`No place to stay on ${bare.length === 1 ? "the night" : "the nights"} of ${bare.map(shortDay).join(", ")}.`);
  }

  // Stays that no longer match the days planned in that place.
  for (const s of stays) {
    const place = input.places.find((p) => p.id === s.destinationId);
    if (!place?.arriveOn || !place.departOn || !s.endsAt) continue;
    if (startDay(s) !== place.arriveOn || endDay(s) !== place.departOn) {
      issues.push(`"${s.title}" runs ${shortDay(startDay(s))} to ${shortDay(endDay(s))}, but the plan is in ${place.name} from ${shortDay(place.arriveOn)} to ${shortDay(place.departOn)}.`);
    }
  }

  // Activities on a day the family is somewhere else.
  for (const s of steps.filter((x) => x.kind === "activity")) {
    const place = input.places.find((p) => p.id === s.destinationId);
    if (place?.arriveOn && place.departOn && (startDay(s) < place.arriveOn || startDay(s) > place.departOn)) {
      issues.push(`"${s.title}" is on ${shortDay(startDay(s))}, when you are not in ${place.name}.`);
    }
  }

  // Two timed key points at once.
  const timed = steps.filter((s) => !s.allDay && s.endsAt && s.kind !== "lodging").sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  timed.forEach((a, i) => {
    for (const b of timed.slice(i + 1)) if (b.startsAt < a.endsAt!) issues.push(`"${a.title}" and "${b.title}" overlap.`);
  });

  // Too much in one day. Two groups doing different things at once is one activity each.
  if (input.pace) {
    const perDay = new Map<string, number>();
    const add = (d: string) => perDay.set(d, (perDay.get(d) ?? 0) + 1);
    steps.filter((s) => s.kind === "activity").forEach((s) => add(startDay(s)));
    input.slots.filter((s) => s.options.some((o) => o.pickedFor)).forEach((s) => add(s.onDate));
    for (const [d, n] of [...perDay].sort()) {
      if (n > DAILY_LIMIT[input.pace]) issues.push(`${shortDay(d)} has ${n} activities, which is a lot for a ${input.pace} trip.`);
    }
  }

  // Split days: every group needs an adult, and both need something to do.
  for (const s of input.slots) {
    const one = s.options.some((o) => o.pickedFor === "one");
    const two = s.options.some((o) => o.pickedFor === "two");
    if (!one && !two) continue;
    const when = `${shortDay(s.onDate)} ${s.part}`;
    if (!one || !two) issues.push(`${when}: only one group has something picked.`);
    const inOne = input.travelers.filter((t) => s.groupOne.includes(t.id));
    const inTwo = input.travelers.filter((t) => !s.groupOne.includes(t.id));
    if (!inOne.length || !inTwo.length) issues.push(`${when}: choose who is in group 1.`);
    else if (![inOne, inTwo].every((g) => g.some((t) => t.kind === "adult"))) issues.push(`${when}: one group has no adult.`);
  }
  return issues;
}

// ---------------------------------------------------------------------------
// What to book, in what order
// ---------------------------------------------------------------------------

export type OrderStep = {
  id: string;
  kind: ItineraryKind;
  title: string;
  startsAt: Date;
  bookingStatus: BookingStatus;
  firmness: Firmness;
  bookingOpensOn: string | null;
  freeCancelUntil: string | null;
};

const KIND_ORDER: Partial<Record<ItineraryKind, number>> = { flight: 0, lodging: 1 };
const FIRM_ORDER: Record<Firmness, number> = { fixed: 0, flexible: 1, optional: 2 };

/**
 * Splits the open bookings into now, later and can wait. Flights come
 * first because the beds depend on their dates; then fixed before flexible,
 * then date. Booked steps with a free-cancellation date still ahead are
 * listed, since that is the last day to change your mind.
 */
export function bookingOrder<T extends OrderStep>(steps: T[], today: string) {
  const rank = (a: T, b: T) =>
    (KIND_ORDER[a.kind] ?? 2) - (KIND_ORDER[b.kind] ?? 2) || FIRM_ORDER[a.firmness] - FIRM_ORDER[b.firmness] || a.startsAt.getTime() - b.startsAt.getTime();
  const open = steps.filter((s) => s.bookingStatus === "needs_booking").sort(rank);
  const notYet = (s: T) => s.bookingOpensOn != null && s.bookingOpensOn > today;
  return {
    now: open.filter((s) => !notYet(s) && s.firmness !== "optional"),
    later: open.filter(notYet).sort((a, b) => a.bookingOpensOn!.localeCompare(b.bookingOpensOn!)),
    canWait: open.filter((s) => !notYet(s) && s.firmness === "optional"),
    cancelBy: steps
      .filter((s) => (s.bookingStatus === "booked" || s.bookingStatus === "confirmed") && s.freeCancelUntil != null && s.freeCancelUntil >= today)
      .sort((a, b) => a.freeCancelUntil!.localeCompare(b.freeCancelUntil!)),
  };
}

/** Whether a route is as long as they wanted, for a note on the page. */
export function lengthNote(route: PlanRoute, when: WhenDials): string | null {
  const { min, max } = nightsRange(when);
  const n = routeNights(route);
  return when.days == null || (n >= min && n <= max) ? null : n < min ? "Shorter than you asked for." : "Longer than you asked for.";
}
