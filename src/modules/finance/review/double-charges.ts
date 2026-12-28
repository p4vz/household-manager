import "server-only";
import { aliasedTable, and, desc, eq, inArray, notInArray } from "drizzle-orm";
import { db } from "@/core/db/client";
import { visibleTo, type Viewer } from "../access";
import { stripAccountNumbers } from "../ingest/redact";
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

export type ChargeDetail = {
  id: string;
  date: string;
  amount: number;
  merchant: string;
  /** The bank's own wording, with long numbers removed. */
  bankText: string;
  memo: string | null;
  category: string | null;
  subcategory: string | null;
  notes: string | null;
  pending: boolean;
  source: "simplefin" | "csv";
  addedAt: Date;
  accountId: string;
  account: string;
};

export type DoubleChargeDetail = {
  id: string;
  status: DoubleChargeStatus;
  charges: [ChargeDetail, ChargeDetail];
  /** The bank described both charges in exactly the same words, long numbers included. */
  sameBankText: boolean;
  /** Latest other transactions at the same merchant, refunds included, newest first. */
  others: ChargeDetail[];
};

/** The two transactions behind a flag, in full. Null when it doesn't exist or its account is hidden from `viewer`. */
export async function doubleChargeDetail(viewer: Viewer, id: string): Promise<DoubleChargeDetail | null> {
  const [pair] = await db().select().from(d).where(eq(d.id, id));
  if (!pair) return null;
  const ids = [pair.firstId, pair.secondId];
  const read = () =>
    db()
      .select({ txn: financeTransactions, displayName: financeAccounts.displayName, bankName: financeAccounts.bankName })
      .from(financeTransactions)
      .innerJoin(financeAccounts, eq(financeAccounts.id, financeTransactions.accountId));
  const rows = await read().where(and(visibleTo(viewer), inArray(financeTransactions.id, ids)));
  const first = rows.find((r) => r.txn.id === pair.firstId);
  const second = rows.find((r) => r.txn.id === pair.secondId);
  if (!first || !second) return null;
  const others = await read()
    .where(and(visibleTo(viewer), eq(financeTransactions.merchant, second.txn.merchant), notInArray(financeTransactions.id, ids)))
    .orderBy(desc(financeTransactions.postedDate), desc(financeTransactions.id))
    .limit(12);
  const detail = ({ txn, displayName, bankName }: (typeof rows)[number]): ChargeDetail => ({
    id: txn.id,
    date: txn.postedDate,
    amount: txn.amount,
    merchant: txn.merchant,
    bankText: stripAccountNumbers(txn.description, txn.merchant),
    memo: txn.memo,
    category: txn.category,
    subcategory: txn.subcategory,
    notes: txn.notes,
    pending: txn.pending,
    source: txn.source,
    addedAt: txn.createdAt,
    accountId: txn.accountId,
    account: displayName ?? bankName,
  });
  return {
    id: pair.id,
    status: pair.status,
    charges: [detail(first), detail(second)],
    sameBankText: first.txn.description === second.txn.description,
    others: others.map(detail),
  };
}
