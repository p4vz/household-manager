import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/core/db/client";
import { TRANSFER_CATEGORY, categorizeTransactions } from "../categorize/run";
import { ruleKey } from "../ingest/categorize";
import { visibleTo, type Viewer } from "../access";
import { ACCOUNT_RULE, accountRuleKey } from "../categorize/engine";
import { financeAccounts, financeCategoryRules, financeTransactions as t } from "../schema";

export const DEFAULT_CATEGORIES = [
  "Auto & Transport",
  "Bills & Utilities",
  "Business",
  "Education",
  "Entertainment",
  "Fees & Charges",
  "Food & Dining",
  "Gifts & Donations",
  "Health & Fitness",
  "Home",
  "Income",
  "Kids",
  "Personal Care",
  "Pets",
  "Shopping",
  "Taxes",
  "Travel",
  "Transfer",
] as const;

/**
 * Categorize what is uncategorized: from history first (amount, account,
 * description, memo, recurrence, past categories), then Claude for the
 * ambiguous rest, with that evidence attached. See categorize/engine.ts.
 */
export function categorizeUncategorized(opts: { ai?: boolean; now?: Date } = {}) {
  return categorizeTransactions({ ai: opts.ai ?? true, now: opts.now });
}

const manual = (category: string, subcategory: string | null) => ({
  category,
  subcategory,
  categorySource: "manual" as const,
  categoryReason: null,
  // A person's category decides: a payment to a store card the app doesn't
  // track ("Synchrony Credit Card" for the couch) is spending once it has one.
  isTransfer: TRANSFER_CATEGORY.test(category),
});

async function saveRule(key: string, category: string, subcategory: string | null) {
  await db()
    .insert(financeCategoryRules)
    .values({ merchant: key, category, subcategory, source: "manual" })
    .onConflictDoUpdate({
      target: financeCategoryRules.merchant,
      set: { category, subcategory, source: "manual", updatedAt: new Date() },
    });
}

/** Manual correction: applies to every transaction from that merchant and future syncs. */
export async function setMerchantCategory(merchant: string, category: string, subcategory: string | null) {
  await saveRule(ruleKey(merchant), category, subcategory);
  // "All of them" replaces what was said for single accounts.
  const prefix = `${ruleKey(merchant)}${ACCOUNT_RULE}`;
  await db().delete(financeCategoryRules).where(sql`starts_with(${financeCategoryRules.merchant}, ${prefix})`);
  await db().update(t).set(manual(category, subcategory)).where(eq(t.merchant, merchant));
}

/**
 * The same, from one transaction: for that merchant on its account only (now
 * and in future syncs), or for that one transaction.
 */
export async function setTransactionCategory(viewer: Viewer, id: string, scope: "account" | "one", category: string, subcategory: string | null) {
  const [row] = await db()
    .select({ merchant: t.merchant, accountId: t.accountId })
    .from(t)
    .innerJoin(financeAccounts, eq(financeAccounts.id, t.accountId))
    .where(and(eq(t.id, id), visibleTo(viewer)));
  if (!row) throw new Error("Transaction not found");
  if (scope === "account") await saveRule(accountRuleKey(row.merchant, row.accountId), category, subcategory);
  await db()
    .update(t)
    .set(manual(category, subcategory))
    .where(scope === "one" ? eq(t.id, id) : and(eq(t.merchant, row.merchant), eq(t.accountId, row.accountId)));
}
