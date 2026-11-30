/**
 * Pure matching rules behind ./duplicates.ts (no database, easy to test).
 */

export type CopyRow = { id: string; date: string; amount: number; merchant: string };

const DAY = 86_400_000;
/** A bank's two reports of one charge land within this many days of each other. */
export const COPY_WINDOW_DAYS = 3;
/** Mirror accounts: at least this many charges in common ... */
export const MIRROR_MIN_MATCHES = 5;
/** ... and at least this share of the smaller account's charges. */
export const MIRROR_MIN_SHARE = 0.8;
/** Possible double charges: same merchant and amount within this many days. */
export const DOUBLE_CHARGE_DAYS = 2;
/** Small repeats (transit taps, coffee) are normal and not flagged. */
export const DOUBLE_CHARGE_MIN_AMOUNT = 10;

const cents = (n: number) => Math.round(n * 100);
const gap = (a: string, b: string) => Math.abs(Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY));

/**
 * Pairs each row of `b` with the closest-dated unused row of `a` with the
 * same amount, within the window. Each row is used once, so two real $5
 * coffees stay two.
 */
export function pairCopies(a: CopyRow[], b: CopyRow[], windowDays = COPY_WINDOW_DAYS): { a: string; b: string }[] {
  const used = new Set<string>();
  const out: { a: string; b: string }[] = [];
  const byAmount = new Map<number, CopyRow[]>();
  for (const r of a) byAmount.set(cents(r.amount), [...(byAmount.get(cents(r.amount)) ?? []), r]);
  for (const r of b) {
    let best: CopyRow | null = null;
    for (const c of byAmount.get(cents(r.amount)) ?? []) {
      if (used.has(c.id) || c.id === r.id) continue;
      const g = gap(c.date, r.date);
      if (g > windowDays) continue;
      if (!best || g < gap(best.date, r.date)) best = c;
    }
    if (!best) continue;
    used.add(best.id);
    out.push({ a: best.id, b: r.id });
  }
  return out;
}

/** Two accounts are one card reported twice when nearly all of the smaller one's charges are also on the other. */
export function isMirror(matched: number, countA: number, countB: number): boolean {
  const smaller = Math.min(countA, countB);
  return smaller > 0 && matched >= MIRROR_MIN_MATCHES && matched / smaller >= MIRROR_MIN_SHARE;
}

/**
 * Possible double charges on one account: two charges (money out, at least
 * DOUBLE_CHARGE_MIN_AMOUNT) at the same merchant for the same amount within
 * DOUBLE_CHARGE_DAYS. Rows come in date order; each row is in one pair at most.
 */
export function findDoubleCharges(rows: CopyRow[]): { first: string; second: string }[] {
  const used = new Set<string>();
  const out: { first: string; second: string }[] = [];
  const key = (r: CopyRow) => `${r.merchant.trim().toLowerCase()}|${cents(r.amount)}`;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (used.has(r.id) || r.amount > -DOUBLE_CHARGE_MIN_AMOUNT) continue;
    for (let j = i + 1; j < rows.length; j++) {
      const s = rows[j];
      if (gap(r.date, s.date) > DOUBLE_CHARGE_DAYS) break;
      if (used.has(s.id) || key(s) !== key(r)) continue;
      used.add(r.id);
      used.add(s.id);
      out.push({ first: r.id, second: s.id });
      break;
    }
  }
  return out;
}
