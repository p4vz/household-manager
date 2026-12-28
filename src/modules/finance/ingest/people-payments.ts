import "server-only";
import { and, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { db } from "@/core/db/client";
import { legalNamesFromEnv } from "@/core/ai/sanitize";
import { getSetting, setSetting } from "@/core/settings/store";
import { financeTransactions as t } from "../schema";
import { isPersonPayment, normalizeMerchant } from "./merchant";

/**
 * Zelle and Venmo payments out. Banks call them transfers, which kept them
 * out of spending, but the money leaves the household. They count as spending
 * unless they go to a household member. A switch on the Transactions page
 * puts them back; a category a person set is never touched.
 */
const KEY = "finance.peoplePayments";

export async function countsPeoplePayments(): Promise<boolean> {
  return (await getSetting(KEY)) !== "transfer";
}

/**
 * Money to Pavel or Raisa: every word of the legal name is in "Zelle to …", in
 * any order. Only the recipient counts: banks also print the sender's own name
 * on Venmo payments, and in the note after the reference.
 */
export function toHousehold(text: string, names: readonly string[]): boolean {
  const recipient = /\bzelle\s+(?:payment\s+|transfer\s+)?to\s+(.+?)(?=\s+(?:on|ref|for)\b|\s*[#\d]|$)/i.exec(text)?.[1];
  if (!recipient) return false;
  const words = new Set(recipient.toLowerCase().split(/[^\p{L}]+/u));
  return names.some((n) => {
    const parts = n.split("=")[0].toLowerCase().split(/\s+/).filter(Boolean);
    return parts.length > 1 && parts.every((p) => words.has(p));
  });
}

/** Brings stored rows in line with the switch. Safe to run after every sync. */
export async function applyPeoplePayments(): Promise<number> {
  const spending = await countsPeoplePayments();
  const names = legalNamesFromEnv();
  const rows = await db()
    .select({ id: t.id, amount: t.amount, description: t.description, merchant: t.merchant })
    .from(t)
    .where(
      and(
        eq(t.source, "simplefin"),
        eq(t.isTransfer, spending),
        lt(t.amount, 0),
        // Turning it on takes uncategorized rows only: a "Transfer" category is a decision.
        spending ? isNull(t.category) : or(isNull(t.categorySource), ne(t.categorySource, "manual")),
        sql`(${t.description} || ' ' || ${t.merchant}) ~* '\\m(zelle|venmo)\\M'`,
      ),
    );
  const mine = rows.filter((r) => isPersonPayment(`${r.description} ${r.merchant}`, r.amount) && !toHousehold(r.description, names));
  if (mine.length === 0) return 0;
  if (!spending) {
    await db().update(t).set({ isTransfer: true }).where(
      inArray(
        t.id,
        mine.map((r) => r.id),
      ),
    );
    return mine.length;
  }
  for (const r of mine) {
    // "Zelle Transfer" says nothing; the description names who was paid, so each person can have a category.
    const named = normalizeMerchant(r.description).replace(/\s+on$/i, "");
    const merchant = /^zelle transfer$/i.test(r.merchant) && /^zelle (to|payment to)\s+\S/i.test(named) ? named : r.merchant;
    await db().update(t).set({ isTransfer: false, merchant }).where(eq(t.id, r.id));
  }
  return mine.length;
}

export async function setCountsPeoplePayments(on: boolean): Promise<number> {
  await setSetting(KEY, on ? "spending" : "transfer");
  return applyPeoplePayments();
}
