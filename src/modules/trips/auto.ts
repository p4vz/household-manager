import type { PriceQuery } from "./prices";
import type { BookingStatus, ItineraryKind, TripPlanning } from "./schema";

/**
 * Which prices a trip should be watching now, in the order Pavel set:
 * flights first, because without them there is no trip; stays once the
 * flights are booked; then the rental car, trains and ferries. Pure code.
 */

export const DEAL_STAGES = ["flights", "stays", "ground", "done"] as const;
export type DealStage = (typeof DEAL_STAGES)[number];

/** One step, with its days already in local time. */
export type AutoStep = { id: string; kind: ItineraryKind; title: string; from: string; to: string | null; bookingStatus: BookingStatus; destinationId: string | null };
export type AutoPlace = { id: string; name: string; country: string | null; arriveOn: string | null; departOn: string | null };

const booked = (s: AutoStep) => s.bookingStatus === "booked" || s.bookingStatus === "confirmed";
const live = (steps: AutoStep[]) => steps.filter((s) => s.bookingStatus !== "cancelled");
const GROUND: ItineraryKind[] = ["drive", "train", "ferry"];

export function dealStage(steps: AutoStep[]): DealStage {
  const open = (kinds: ItineraryKind[]) => live(steps).some((s) => kinds.includes(s.kind) && !booked(s));
  return open(["flight"]) ? "flights" : open(["lodging"]) ? "stays" : open(GROUND) ? "ground" : "done";
}

type Party = { adults: number; childAges: number[] };
export type Wanted = { itemId: string | null; query: PriceQuery; target: number | null };

export function wantedWatches(steps: AutoStep[], places: AutoPlace[], fly: TripPlanning["fly"], party: Party, endDate: string, today: string): Wanted[] {
  const mine = live(steps).sort((a, b) => a.from.localeCompare(b.from));
  const open = mine.filter((s) => !booked(s) && s.from > today);
  const stage = dealStage(steps);
  const where = (p: AutoPlace) => [p.name, p.country].filter(Boolean).join(", ");
  if (stage === "flights") {
    const flights = mine.filter((s) => s.kind === "flight");
    const [out, back] = [flights[0], flights.at(-1)!];
    // One round trip only: anything else has to be watched by hand.
    if (!fly || flights.length > 2 || !open.includes(out)) return [];
    return [{ itemId: out.id, target: fly.maxFare, query: { kind: "flight", from: fly.from, to: [fly.to], depart: out.from, return: flights.length === 2 ? back.from : null, maxStops: fly.nonstop ? 0 : 1, ...party } }];
  }
  if (stage === "stays") {
    return open.flatMap((s): Wanted[] => {
      const p = places.find((x) => x.id === s.destinationId);
      return s.kind === "lodging" && s.to && s.to > s.from && p ? [{ itemId: s.id, target: null, query: { kind: "stay", place: where(p), checkIn: s.from, checkOut: s.to, ...party } }] : [];
    });
  }
  if (stage !== "ground") return [];
  const out: Wanted[] = [];
  const drives = open.filter((s) => s.kind === "drive");
  // Someone who flew in and drives needs a rental. Someone who drove from home has a car.
  if (drives.length && mine.some((s) => s.kind === "flight")) {
    const first = drives[0];
    const at = places.find((p) => p.departOn === first.from) ?? places.find((p) => p.arriveOn && p.departOn && p.arriveOn <= first.from && first.from <= p.departOn) ?? places[0];
    const last = drives.at(-1)!;
    const until = drives.length > 1 && last.from > first.from ? last.from : endDate;
    if (at && until > first.from) out.push({ itemId: first.id, target: null, query: { kind: "car", place: where(at), pickUp: first.from, dropOff: until, ...party } });
  }
  for (const s of open.filter((x) => x.kind === "train" || x.kind === "ferry")) {
    const from = places.find((p) => p.departOn === s.from);
    const to = places.find((p) => p.arriveOn === (s.to ?? s.from) && p.id !== from?.id);
    if (from && to) out.push({ itemId: s.id, target: null, query: { kind: "rail", from: from.name, to: to.name, on: s.from, ...party } });
  }
  return out;
}

/** Same search, whatever order its fields come back from the database in. Ages aside: a birthday is no new trip. */
export function watchKey(q: PriceQuery): string {
  switch (q.kind) {
    case "flight":
      return ["flight", q.from, q.to, q.depart, q.return, q.maxStops].join("|");
    case "hotel":
      return ["hotel", q.hotel, q.checkIn, q.checkOut].join("|");
    case "stay":
      return ["stay", q.place, q.checkIn, q.checkOut].join("|");
    case "car":
      return ["car", q.place, q.pickUp, q.dropOff].join("|");
    case "rail":
      return ["rail", q.from, q.to, q.on].join("|");
  }
}
