import "server-only";
import { and, asc, eq, gte, isNotNull } from "drizzle-orm";
import { db } from "@/core/db/client";
import { recordReviewAction, type TxnSnapshot } from "../review/log";
import {
  financeAccounts,
  financeDoubleCharges,
  financeReviewQuestions,
  financeTransactionLinks,
  financeTransactions as t,
  type Owner,
} from "../schema";
import { kindsCompatible } from "./account-kind";
import { findDoubleCharges, isMirror, pairCopies, type CopyRow } from "./duplicates-core";

export { findDoubleCharges, isMirror, pairCopies } from "./duplicates-core";

/**
 * Keeps each real charge in Finance once, and points out the ones that may
 * really have been charged twice.
 *
 * 1. Mirror accounts. Some banks report one card as two SimpleFIN accounts
 *    (Wells Fargo: the Signify account and the card on it), every charge on
 *    both, often a day apart. An account whose charges are nearly all also on
 *    another account of the same bank is marked a copy of it (mirrorOfId),
 *    and the charges found in both are kept only on the main account. A
 *    manual category, notes, trip links and review answers move over first.
 * 2. Possible double charges on one account (same merchant and amount, a day
 *    or two apart) are only flagged: real double charges happen and are for
 *    a person to check with the bank.
 */

const DAY = 86_400_000;
/** How far back mirror accounts and double charges are looked for. */
const LOOKBACK_DAYS = 120;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

type Account = typeof financeAccounts.$inferSelect;

export type DuplicateCleanup = { mirrorsFound: number; copiesRemoved: number; doubleChargesFlagged: number };

export async function cleanUpDuplicates(opts: { now?: Date; since?: Date } = {}): Promise<DuplicateCleanup> {
  const now = opts.now ?? new Date();
  const from = isoDay(new Date(now.getTime() - LOOKBACK_DAYS * DAY));
  const mirrorsFound = await detectMirrors(from);
  const copiesRemoved = await removeMirrorCopies(opts.since ?? now);
  const doubleChargesFlagged = await flagDoubleCharges(from);
  return { mirrorsFound, copiesRemoved, doubleChargesFlagged };
}

async function bankRows(accountId: string, from?: string): Promise<CopyRow[]> {
  return db()
    .select({ id: t.id, date: t.postedDate, amount: t.amount, merchant: t.merchant })
    .from(t)
    .where(and(eq(t.accountId, accountId), eq(t.source, "simplefin"), ...(from ? [gte(t.postedDate, from)] : [])))
    .orderBy(asc(t.postedDate));
}

/** Marks bank-synced accounts that repeat another account's charges. Returns how many were marked. */
async function detectMirrors(from: string): Promise<number> {
  const accounts = await db()
    .select()
    .from(financeAccounts)
    .where(and(isNotNull(financeAccounts.simplefinId), eq(financeAccounts.active, true)));
  const open = accounts.filter((a) => !a.mirrorOfId);
  const rows = new Map<string, CopyRow[]>();
  for (const a of open) rows.set(a.id, await bankRows(a.id, from));

  let marked = 0;
  const done = new Set<string>();
  for (const a of open) {
    for (const b of open) {
      if (a.id >= b.id || done.has(a.id) || done.has(b.id)) continue;
      if (!sameBank(a, b) || !kindsCompatible(a.kind, b.kind)) continue;
      const ra = rows.get(a.id)!;
      const rb = rows.get(b.id)!;
      const matched = pairCopies(ra, rb).length;
      if (!isMirror(matched, ra.length, rb.length)) continue;
      // The copy is the account with fewer charges (the card inside the
      // account); on a tie, the one with the smaller balance.
      const [main, copy] =
        ra.length !== rb.length
          ? ra.length > rb.length
            ? [a, b]
            : [b, a]
          : Math.abs(a.balance ?? 0) >= Math.abs(b.balance ?? 0)
            ? [a, b]
            : [b, a];
      if (copy.mirrorDismissed) continue;
      await db().update(financeAccounts).set({ mirrorOfId: main.id }).where(eq(financeAccounts.id, copy.id));
      done.add(copy.id);
      marked++;
    }
  }
  return marked;
}

const sameBank = (a: Account, b: Account) =>
  (a.institution ?? "").trim().toLowerCase() === (b.institution ?? "").trim().toLowerCase();

/**
 * Drops a mirror account's charges that its main account also has. Rows that
 * were already in Finance before this run are logged in the Finance review's
 * change log (with Undo) for the account's owner; fresh copies from this
 * sync are simply not kept.
 */
async function removeMirrorCopies(since: Date): Promise<number> {
  const mirrors = await db()
    .select()
    .from(financeAccounts)
    .where(and(isNotNull(financeAccounts.mirrorOfId), eq(financeAccounts.mirrorDismissed, false)));
  let removed = 0;
  for (const m of mirrors) {
    const copyRows = await db().select().from(t).where(eq(t.accountId, m.id));
    if (!copyRows.length) continue;
    const mainRows = await db().select().from(t).where(eq(t.accountId, m.mirrorOfId!));
    const pairs = pairCopies(
      mainRows.map((r) => ({ id: r.id, date: r.postedDate, amount: r.amount, merchant: r.merchant })),
      copyRows.map((r) => ({ id: r.id, date: r.postedDate, amount: r.amount, merchant: r.merchant })),
    );
    if (!pairs.length) continue;
    const mainById = new Map(mainRows.map((r) => [r.id, r]));
    const copyById = new Map(copyRows.map((r) => [r.id, r]));
    const gone: (typeof t.$inferSelect)[] = [];

    await db().transaction(async (tx) => {
      for (const p of pairs) {
        const keep = mainById.get(p.a)!;
        const drop = copyById.get(p.b)!;
        // A person's category or notes on the copy win over an automatic one.
        const carry: Partial<typeof t.$inferInsert> = {};
        if (drop.categorySource === "manual" && keep.categorySource !== "manual") {
          Object.assign(carry, { category: drop.category, subcategory: drop.subcategory, categorySource: "manual", categoryReason: null });
        } else if (!keep.category && drop.category) {
          Object.assign(carry, { category: drop.category, subcategory: drop.subcategory, categorySource: drop.categorySource, categoryReason: drop.categoryReason });
        }
        if (drop.notes && !keep.notes) carry.notes = drop.notes;
        if (drop.isTransfer && !keep.isTransfer) carry.isTransfer = true;
        if (Object.keys(carry).length) await tx.update(t).set(carry).where(eq(t.id, keep.id));
        // Trip/upkeep links and review answers follow the charge, unless the main one has its own.
        const links = await tx.select().from(financeTransactionLinks).where(eq(financeTransactionLinks.transactionId, drop.id));
        for (const l of links) {
          await tx.insert(financeTransactionLinks).values({ ...l, transactionId: keep.id }).onConflictDoNothing();
        }
        const [answer] = await tx.select().from(financeReviewQuestions).where(eq(financeReviewQuestions.transactionId, drop.id));
        if (answer) await tx.insert(financeReviewQuestions).values({ ...answer, transactionId: keep.id }).onConflictDoNothing();
        await tx.delete(t).where(eq(t.id, drop.id));
        gone.push(drop);
      }
    });

    removed += gone.length;
    const logged = gone.filter((r) => r.createdAt < since);
    if (logged.length) {
      const [main] = await db().select().from(financeAccounts).where(eq(financeAccounts.id, m.mirrorOfId!));
      const name = (a: Account) => a.displayName ?? a.bankName;
      await recordReviewAction(
        viewerFor(m.owner),
        "remove_duplicates",
        `Removed ${logged.length} ${logged.length === 1 ? "charge" : "charges"} that the bank reported twice: once on ${name(main)} and again on its copy, ${name(m)}`,
        { removed: logged.map(snapshot) },
      );
    }
  }
  return removed;
}

const viewerFor = (owner: Owner) => (owner === "user2" ? "user2" : "user1");

function snapshot(row: typeof t.$inferSelect): TxnSnapshot {
  return { ...row, createdAt: row.createdAt.toISOString() };
}

/** Records new possible double charges (never removes anything). Returns how many were added. */
async function flagDoubleCharges(from: string): Promise<number> {
  const accounts = await db().select({ id: financeAccounts.id }).from(financeAccounts).where(eq(financeAccounts.active, true));
  let added = 0;
  for (const a of accounts) {
    const rows = await db()
      .select({ id: t.id, date: t.postedDate, amount: t.amount, merchant: t.merchant })
      .from(t)
      .where(and(eq(t.accountId, a.id), gte(t.postedDate, from), eq(t.pending, false), eq(t.isTransfer, false)))
      .orderBy(asc(t.postedDate), asc(t.createdAt));
    const pairs = findDoubleCharges(rows);
    if (!pairs.length) continue;
    const result = await db()
      .insert(financeDoubleCharges)
      .values(pairs.map((p) => ({ firstId: p.first, secondId: p.second })))
      .onConflictDoNothing()
      .returning({ id: financeDoubleCharges.id });
    added += result.length;
  }
  return added;
}

/** For tests and the Accounts page: accounts currently marked as copies. */
export async function mirrorAccounts() {
  return db()
    .select({ id: financeAccounts.id, mirrorOfId: financeAccounts.mirrorOfId })
    .from(financeAccounts)
    .where(and(isNotNull(financeAccounts.mirrorOfId), eq(financeAccounts.mirrorDismissed, false)));
}
