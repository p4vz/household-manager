import "server-only";
import { aliasedTable, and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/core/db/client";
import { visibleTo, type Viewer } from "../access";
import { financeAccounts, financeDoubleCharges as d, financeTransactions, type DoubleChargeStatus } from "../schema";

/**
 * Possible double charges found after each bank sync (../ingest/duplicates):
 * same merchant and amount on one account, a day or two apart. Nothing is
 * removed; a member checks each pair against the bank statement.
 */

const first = aliasedTable(financeTransactions, "first_txn");
const second = aliasedTable(financeTransactions, "second_txn");

export type DoubleCharge = {
  id: string;
  status: DoubleChargeStatus;
  merchant: string;
  amount: number;
  account: string;
  firstDate: string;
  secondDate: string;
};

/** Pairs still to look at (open) and the ones being disputed with the bank. */
export async function doubleCharges(viewer: Viewer, opts: { statuses?: DoubleChargeStatus[]; limit?: number } = {}): Promise<DoubleCharge[]> {
  const rows = await db()
    .select({
      id: d.id,
      status: d.status,
      merchant: second.merchant,
      amount: second.amount,
      displayName: financeAccounts.displayName,
      bankName: financeAccounts.bankName,
      firstDate: first.postedDate,
      secondDate: second.postedDate,
    })
    .from(d)
    .innerJoin(first, eq(first.id, d.firstId))
    .innerJoin(second, eq(second.id, d.secondId))
    .innerJoin(financeAccounts, eq(financeAccounts.id, second.accountId))
    .where(and(visibleTo(viewer), inArray(d.status, opts.statuses ?? ["open", "disputed"])))
    .orderBy(desc(second.postedDate))
    .limit(opts.limit ?? 50);
  return rows.map(({ displayName, bankName, ...r }) => ({ ...r, account: displayName ?? bankName }));
}

export async function setDoubleChargeStatus(viewer: Viewer, id: string, status: DoubleChargeStatus) {
  const [row] = await db()
    .select({ id: d.id })
    .from(d)
    .innerJoin(second, eq(second.id, d.secondId))
    .innerJoin(financeAccounts, eq(financeAccounts.id, second.accountId))
    .where(and(eq(d.id, id), visibleTo(viewer)));
  if (!row) throw new Error("That charge is not available to you");
  await db().update(d).set({ status, updatedAt: new Date() }).where(eq(d.id, id));
}
