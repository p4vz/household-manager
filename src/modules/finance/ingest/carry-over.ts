import "server-only";
import { eq } from "drizzle-orm";
import type { Db } from "@/core/db/client";
import { financeReviewQuestions, financeTransactionLinks, financeTransactions as t } from "../schema";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Row = typeof t.$inferSelect;

/**
 * Before one of two rows for the same charge is dropped, moves what people
 * (or an import) added to it onto the row that stays: its category, notes,
 * transfer mark, trip/upkeep links and review answer.
 */
export async function carryOver(tx: Tx, keep: Row, drop: Row): Promise<void> {
  // A person's category or notes on the dropped row win over an automatic one.
  const carry: Partial<typeof t.$inferInsert> = {};
  if (drop.categorySource === "manual" && keep.categorySource !== "manual") {
    Object.assign(carry, { category: drop.category, subcategory: drop.subcategory, categorySource: "manual", categoryReason: null });
  } else if (!keep.category && drop.category) {
    Object.assign(carry, { category: drop.category, subcategory: drop.subcategory, categorySource: drop.categorySource, categoryReason: drop.categoryReason });
  }
  if (drop.notes && !keep.notes) carry.notes = drop.notes;
  if (drop.isTransfer && !keep.isTransfer) carry.isTransfer = true;
  if (Object.keys(carry).length) await tx.update(t).set(carry).where(eq(t.id, keep.id));
  // Links and review answers follow the charge, unless the kept row has its own.
  const links = await tx.select().from(financeTransactionLinks).where(eq(financeTransactionLinks.transactionId, drop.id));
  for (const l of links) {
    await tx.insert(financeTransactionLinks).values({ ...l, transactionId: keep.id }).onConflictDoNothing();
  }
  const [answer] = await tx.select().from(financeReviewQuestions).where(eq(financeReviewQuestions.transactionId, drop.id));
  if (answer) await tx.insert(financeReviewQuestions).values({ ...answer, transactionId: keep.id }).onConflictDoNothing();
}
