import { addDays } from "@/core/time/zoned";
import type { BookingStatus, ItineraryKind } from "./schema";

/**
 * Getting a step booked: links with the dates filled in, reading a pasted
 * confirmation, and which dates deserve a reminder. Pure code. The app never
 * books or pays; the person does that on the supplier's own site.
 */

type LinkStep = { kind: ItineraryKind; title: string; bookingUrl: string | null };
export type BookingLink = { label: string; url: string };

const q = (base: string, params: Record<string, string>) => `${base}?${new URLSearchParams(params)}`;

/** Where to book a step. A page saved on the step comes first. */
export function bookingLinks(step: LinkStep, when: { from: string; to: string | null }, place: string | null, party: { adults: number; childAges: number[] }, returnOn: string | null = null): BookingLink[] {
  const links: BookingLink[] = [];
  if (step.bookingUrl && /^https?:\/\//.test(step.bookingUrl)) links.push({ label: "Booking page", url: step.bookingUrl });
  if (step.kind === "flight") {
    // "Philadelphia to Zurich, then train to Lucerne": only the flight goes into the search.
    const leg = step.title.replace(/,? then .*$/i, "");
    const clear = / to /i.test(leg) && !/^(train|drive|bus|ferry)\b/i.test(leg);
    const search = (when: string) => (clear ? q("https://www.google.com/travel/flights", { q: `${leg} ${when}` }) : "https://www.google.com/travel/flights");
    if (returnOn && clear) links.push({ label: "Google Flights, round trip", url: search(`on ${when.from} returning ${returnOn}`) });
    links.push({ label: returnOn && clear ? "One way" : "Google Flights", url: search(`on ${when.from}`) });
  } else if (step.kind === "lodging") {
    // "Stay in Wengen" is a planner's placeholder: look in the place. Anything else is a hotel's name.
    const what = /^stay in /i.test(step.title) ? (place ?? step.title.replace(/^stay in /i, "")) : [step.title, place].filter(Boolean).join(", ");
    const params = new URLSearchParams({
      ss: what,
      checkin: when.from,
      checkout: when.to && when.to > when.from ? when.to : addDays(when.from, 1),
      group_adults: String(party.adults),
      group_children: String(party.childAges.length),
      no_rooms: "1",
    });
    for (const age of party.childAges) params.append("age", String(age));
    links.push({ label: "Booking.com", url: `https://www.booking.com/searchresults.html?${params}` });
    links.push({ label: "Google Hotels", url: q("https://www.google.com/travel/search", { q: `hotels ${what}` }) });
  } else {
    links.push({ label: "Find tickets", url: q("https://www.google.com/search", { q: [step.title, place, "official tickets"].filter(Boolean).join(" ") }) });
  }
  return links;
}

// ---------------------------------------------------------------------------
// Reading a confirmation. Runs in the browser: the email is never sent anywhere.
// ---------------------------------------------------------------------------

export type ReadBooking = { confirmation: string | null; cost: number | null; freeCancelUntil: string | null };

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const iso = (y: number, m: number, d: number) => {
  const s = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const t = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === s ? s : null;
};

/** The first date written out in a piece of text. All-number dates are skipped unless ISO: 07/08 is two different days. */
function firstDate(s: string): string | null {
  const month = `(${MONTHS.join("|")})[a-z]*\\.?`;
  const found = [
    { m: /(\d{4})-(\d{2})-(\d{2})/.exec(s), read: (m: RegExpExecArray) => iso(+m[1], +m[2], +m[3]) },
    { m: new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${month},?\\s+(\\d{4})`, "i").exec(s), read: (m: RegExpExecArray) => iso(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]) },
    { m: new RegExp(`\\b${month}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})`, "i").exec(s), read: (m: RegExpExecArray) => iso(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]) },
  ]
    .filter((f): f is typeof f & { m: RegExpExecArray } => f.m != null)
    .sort((a, b) => a.m.index - b.m.index)[0];
  return found ? found.read(found.m) : null;
}

/** What a pasted confirmation says. Only US dollars count as a cost; anything unsure stays empty for the person. */
export function readConfirmation(text: string): ReadBooking {
  const t = text.slice(0, 50_000).replace(/[\u00a0\t ]+/g, " ");

  const label = /(?:confirmation|reservation|booking|record locator|reference|itinerary|\bpnr\b)(?: (?:number|code|no\.?|id|reference|#))*\s*(?:is\b)?\s*[:#]?\s*/gi;
  let confirmation: string | null = null;
  for (const m of t.matchAll(label)) {
    const next = /^[#:\s]*([A-Z0-9][A-Z0-9.-]{4,18}[A-Z0-9])\b/.exec(t.slice(m.index + m[0].length));
    // Six capitals or more: an airline code. With digits: anyone's. An all-capitals heading is neither.
    if (next && (/\d/.test(next[1]) || (/^[A-Z]{6}$/.test(next[1]) && !/^(NUMBER|DETAIL|STATUS|TRAVEL|FLIGHT|PLEASE|THANKS)$/.test(next[1])))) {
      confirmation = next[1];
      break;
    }
  }

  const amount = String.raw`(?:US ?\$|USD ?\$?|\$) ?(\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\d+(?:\.\d{2})?)`;
  const totals = [...t.matchAll(new RegExp(`\\b(?:grand total|total|amount (?:paid|charged)|you paid)\\b[^$\\n]{0,40}\\n?[^$\\n]{0,20}?${amount}`, "gi"))].map((m) => Number(m[1].replace(/,/g, "")));
  const cost = totals.length ? Math.max(...totals) : null;

  let freeCancelUntil: string | null = null;
  for (const m of t.matchAll(/(?:free cancell?ation|cancel(?:led)? (?:for )?free|fully refundable|cancel without (?:a )?(?:fee|charge|penalty))[^.\n]{0,20}?\b(until|before|by|through|up to|prior to)\b/gi)) {
    const d = firstDate(t.slice(m.index + m[0].length, m.index + m[0].length + 60));
    if (!d) continue;
    // "before 10 July" can mean the 9th is the last safe day.
    freeCancelUntil = /before|prior/i.test(m[1]) ? addDays(d, -1) : d;
    break;
  }
  return { confirmation, cost, freeCancelUntil };
}

// ---------------------------------------------------------------------------
// Reminders
// ---------------------------------------------------------------------------

type DatedStep = { id: string; title: string; bookingStatus: BookingStatus; bookingOpensOn: string | null; freeCancelUntil: string | null; backupForId: string | null };

/** Things to say today: sales open, or free cancellation ends within three days. The date is in the key, so moving it re-arms the reminder. */
export function bookingReminders(steps: DatedStep[], today: string): { key: string; line: string }[] {
  return steps.flatMap((s) => {
    if (s.bookingStatus === "needs_booking" && s.bookingOpensOn === today) {
      return [{ key: `trips:${s.id}:opens:${today}`, line: `${s.title}: booking opens today` }];
    }
    const until = s.freeCancelUntil;
    if ((s.bookingStatus !== "booked" && s.bookingStatus !== "confirmed") || !until || until < today || until > addDays(today, 3)) return [];
    const stage = until === today ? "today" : "soon";
    const what = s.backupForId ? `${s.title} (backup)` : s.title;
    const day = new Date(`${until}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
    return [{ key: `trips:${s.id}:cancel:${stage}:${until}`, line: stage === "today" ? `${what}: last day to cancel free` : `${what}: free to cancel until ${day}` }];
  });
}
