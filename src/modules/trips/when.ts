import { addDays } from "@/core/time/zoned";

/**
 * When to go, as loosely as the person likes: some months, a date plus or
 * minus a few days, or no idea yet. Pure code. Whatever is left out is
 * filled in here, so no combination of dials is ever refused.
 */

export type WhenDials = {
  mode: "months" | "around" | "any";
  /** "2027-07". Used when mode is "months". */
  months: string[];
  /** A leaving date. Used when mode is "around". */
  around: string | null;
  plusMinus: number;
  /** Days away, counting the day they leave and the day they get home. Null: open. */
  days: number | null;
  daysPlusMinus: number;
  /** Anything else about timing, in their words. */
  note: string | null;
};

export const ANY_TIME: WhenDials = { mode: "any", months: [], around: null, plusMinus: 3, days: null, daysPlusMinus: 2, note: null };

/** The days they could leave on, both ends included. */
export type LeaveWindow = { from: string; to: string };

/** Google Flights sells about eleven months ahead. */
const HORIZON = 330;

const monthEnd = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** Always at least one window, in order, never in the past. */
export function leaveWindows(d: WhenDials, today: string): LeaveWindow[] {
  const soonest = addDays(today, 1);
  const clip = (w: LeaveWindow) => (w.to < soonest ? [] : [{ from: w.from < soonest ? soonest : w.from, to: w.to }]);
  let windows: LeaveWindow[] = [];
  if (d.mode === "months") windows = [...new Set(d.months)].sort().flatMap((m) => clip({ from: `${m}-01`, to: monthEnd(m) }));
  if (d.mode === "around" && d.around) windows = clip({ from: addDays(d.around, -d.plusMinus), to: addDays(d.around, d.plusMinus) });
  if (!windows.length) return [{ from: addDays(today, 14), to: addDays(today, HORIZON) }];
  // Neighbouring months become one stretch.
  return windows.reduce<LeaveWindow[]>((out, w) => {
    const last = out.at(-1);
    if (last && addDays(last.to, 1) >= w.from) last.to = w.to;
    else out.push({ ...w });
    return out;
  }, []);
}

/** Fewest and most nights away. Seven days away is six nights. */
export function nightsRange(d: Pick<WhenDials, "days" | "daysPlusMinus">): { min: number; max: number } {
  if (d.days == null) return { min: 2, max: 16 };
  const nights = Math.max(1, d.days - 1);
  return { min: Math.max(1, nights - d.daysPlusMinus), max: Math.min(45, nights + d.daysPlusMinus) };
}

export function inWindows(windows: LeaveWindow[], day: string): boolean {
  return windows.some((w) => w.from <= day && day <= w.to);
}

export function monthName(month: string): string {
  return new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}

export function monthsAhead(today: string, count = 12): string[] {
  const [y, m] = today.split("-").map(Number);
  return Array.from({ length: count }, (_, i) => new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 7));
}

const dayInWords = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** "July or August 2027, about 10 days (give or take 2)". Also what the AI is told, so no all-number dates. */
export function describeWhen(d: WhenDials): string {
  const give = (n: number, unit: string) => (n ? ` (give or take ${n} ${n === 1 ? unit : `${unit}s`})` : "");
  const when =
    d.mode === "months" && d.months.length
      ? [...d.months].sort().map(monthName).join(" or ")
      : d.mode === "around" && d.around
        ? `leaving around ${dayInWords(d.around)}${give(d.plusMinus, "day")}`
        : "any time";
  const long = d.days == null ? "any length" : `about ${d.days} ${d.days === 1 ? "day" : "days"}${give(d.daysPlusMinus, "day")}`;
  return [when, long, d.note].filter(Boolean).join(", ");
}
