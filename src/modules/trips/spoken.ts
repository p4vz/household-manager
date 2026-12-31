/** Turning a spoken phrase into what a form field takes. Pure code, runs in the browser. */

const SMALL = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/** "$15,000", "fifteen thousand" and "3.5" alike. Null when there is no number in it. */
export function spokenNumber(text: string): number | null {
  const t = text.toLowerCase().replace(/(\d),(?=\d{3})/g, "$1");
  const digits = /\d+(?:\.\d+)?/.exec(t);
  if (digits) return Number(digits[0]) * (/^\s*(thousand|k)\b/.test(t.slice(digits.index + digits[0].length)) ? 1000 : 1);
  let total = 0;
  let part = 0;
  let any = false;
  for (const w of t.split(/[^a-z]+/)) {
    const [small, ten] = [SMALL.indexOf(w), TENS.indexOf(w)];
    if (small >= 0) part += small;
    else if (ten >= 0) part += (ten + 2) * 10;
    else if (w === "hundred") part = (part || 1) * 100;
    else if (w === "thousand") {
      total += (part || 1) * 1000;
      part = 0;
    } else continue;
    any = true;
  }
  return any ? total + part : null;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** "July 10th" and "the 10th of July 2027" as YYYY-MM-DD. Without a year, the next one coming. */
export function spokenDate(text: string, today: string): string | null {
  const t = text.toLowerCase();
  const month = MONTHS.findIndex((m) => new RegExp(`\\b${m}\\b`).test(t));
  const year = /\b20\d\d\b/.exec(t)?.[0];
  const day = Number(/\b(\d{1,2})(?:st|nd|rd|th)?\b/.exec(t)?.[1]);
  if (month < 0 || !day || day > 31) return null;
  const on = (y: string | number) => `${y}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const iso = year ? on(year) : on(today.slice(0, 4)) > today ? on(today.slice(0, 4)) : on(Number(today.slice(0, 4)) + 1);
  const real = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(real.getTime()) && real.toISOString().slice(0, 10) === iso ? iso : null;
}

/** The field's new value, or null when the phrase doesn't fit it. Text is added to what is there. */
export function spokenValue(type: string, old: string, said: string, today: string): string | null {
  if (type === "date") return spokenDate(said, today);
  if (type === "number") return spokenNumber(said)?.toString() ?? null;
  return old.trim() ? `${old.trim()}${/[.,;:!?]$/.test(old.trim()) ? "" : ","} ${said}` : said;
}
