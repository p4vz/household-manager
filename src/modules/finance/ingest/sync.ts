import "server-only";
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, notInArray, sql } from "drizzle-orm";
import { bus } from "@/core/bus";
import { db } from "@/core/db/client";
import { householdTimeZone as tz, zonedParts } from "@/core/time/zoned";
import { financeAccounts, financeBalanceSnapshots, financeSyncRuns, financeTransactions } from "../schema";
import { categorizeTransactions } from "../categorize/run";
import { carryOver } from "./carry-over";
import { cleanUpDuplicates } from "./duplicates";
import { pairCopies } from "./duplicates-core";
import type { Viewer } from "../access";
import { getAccessUrl, newAccountOwner } from "./credentials";
import { applyPeoplePayments } from "./people-payments";
import { guessAccountKind, kindsCompatible } from "./account-kind";
import { refreshGuessedKinds } from "./kinds";
import { isCardPaymentReceived, looksLikeTransfer, normalizeMerchant } from "./merchant";
import { extractLast4, stripAccountNumbers } from "./redact";
import { nameSimilarity } from "../review/reconcile";
import { MIN_MANUAL_SYNC_INTERVAL_MS, MIN_SYNC_INTERVAL_MS, STALE_RUN_MS } from "./schedule";
import { fetchAccounts, type SimplefinAccountSet } from "./simplefin";

const INITIAL_LOOKBACK_DAYS = 89;
const OVERLAP_DAYS = 5;
const DAY = 24 * 60 * 60 * 1000;
/** Banks settle or drop a pending charge within about a week. */
const STUCK_PENDING_DAYS = 7;

export type SyncResult =
  | { status: "skipped"; reason: string }
  | { status: "ok"; inserted: number; accounts: number; messages: string[] }
  | { status: "error"; error: string };

const MIN_INTERVAL: Record<"cron" | "setup" | "manual", number> = {
  cron: MIN_SYNC_INTERVAL_MS,
  manual: MIN_MANUAL_SYNC_INTERVAL_MS,
  // A fresh connection always syncs (unless a run is already in flight).
  setup: 0,
};

/**
 * Pull accounts + transactions from SimpleFIN and upsert them. One HTTP
 * request per run, plus one more when an account still needs its full
 * history (see fetchMissingHistory). Scheduled runs are at least MIN_SYNC_INTERVAL_MS apart,
 * "Sync now" at least MIN_MANUAL_SYNC_INTERVAL_MS after the last run.
 */
export async function syncSimplefin(opts: {
  trigger: "cron" | "setup" | "manual";
  now?: Date;
  fetcher?: typeof fetchAccounts;
}): Promise<SyncResult> {
  const now = opts.now ?? new Date();
  const accessUrl = await getAccessUrl();
  if (!accessUrl) return { status: "skipped", reason: "SimpleFIN is not connected" };

  const [last] = await db()
    .select()
    .from(financeSyncRuns)
    .where(inArray(financeSyncRuns.status, ["ok", "running"]))
    .orderBy(desc(financeSyncRuns.startedAt))
    .limit(1);
  if (last) {
    const age = now.getTime() - last.startedAt.getTime();
    if (last.status === "running" && age < STALE_RUN_MS) return { status: "skipped", reason: "A sync is already running" };
    if (age < MIN_INTERVAL[opts.trigger]) {
      const wait = Math.ceil((MIN_INTERVAL[opts.trigger] - age) / 60_000);
      return {
        status: "skipped",
        reason: opts.trigger === "manual" ? `Synced a few minutes ago. Try again in ${wait} min.` : "Synced recently",
      };
    }
  }

  const [lastOk] = await db()
    .select()
    .from(financeSyncRuns)
    .where(eq(financeSyncRuns.status, "ok"))
    .orderBy(desc(financeSyncRuns.startedAt))
    .limit(1);
  const fullStart = new Date(now.getTime() - INITIAL_LOOKBACK_DAYS * DAY);
  const recentStart = lastOk ? new Date(lastOk.startedAt.getTime() - OVERLAP_DAYS * DAY) : fullStart;
  const start = recentStart > fullStart ? recentStart : fullStart;

  const [run] = await db()
    .insert(financeSyncRuns)
    .values({ trigger: opts.trigger, status: "running", startedAt: now })
    .returning();

  try {
    const fetcher = opts.fetcher ?? fetchAccounts;
    const data = await fetcher(accessUrl, start, now);
    const appliedAt = new Date();
    const owner = await newAccountOwner();
    await flagReconnected(data, start);
    let inserted = await applyAccountSet(data, owner, start);
    await flagStuckPending(now);
    const messages = [...data.errors];
    if (start === fullStart) {
      await markHistoryFetched(data, now);
    } else {
      try {
        const history = await fetchMissingHistory(data, (ids) => fetcher(accessUrl, fullStart, now, ids));
        if (history) {
          inserted += await applyAccountSet(history, owner, fullStart);
          await markHistoryFetched(history, now);
        }
      } catch (err) {
        // The recent transactions are in; the accounts stay flagged, so the next sync tries again.
        console.error(`[finance] history fetch failed: ${err instanceof Error ? err.message : err}`);
        messages.push("Couldn't load older transactions for a newly connected account. The next sync will try again.");
      }
    }
    // One card reported as two accounts keeps each charge once; possible
    // real double charges are flagged for a person, never removed.
    await cleanUpDuplicates({ now, since: appliedAt }).catch((err) =>
      console.error(`[finance] duplicate check failed: ${err instanceof Error ? err.message : err}`),
    );
    await applyPeoplePayments();
    // From history only (no AI here): amount, account, memo, recurrence and
    // past categories. The scheduled run asks Claude about what is left.
    await categorizeTransactions({ ai: false, now }).catch((err) =>
      console.error(`[finance] history categorization failed: ${err instanceof Error ? err.message : err}`),
    );
    await db()
      .update(financeSyncRuns)
      .set({ status: "ok", finishedAt: new Date(), inserted, messages })
      .where(eq(financeSyncRuns.id, run.id));
    await bus.publish("finance", "finance.transactionsSynced", { source: "simplefin", inserted });
    return { status: "ok", inserted, accounts: data.accounts.length, messages };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await db()
      .update(financeSyncRuns)
      .set({ status: "error", finishedAt: new Date(), messages: [error] })
      .where(eq(financeSyncRuns.id, run.id));
    return { status: "error", error };
  }
}

/**
 * A bank whose connection was down for longer than this sync looks back
 * would come back with a hole in its transactions: ask for its full history.
 */
async function flagReconnected(data: SimplefinAccountSet, start: Date) {
  for (const acct of data.accounts) {
    const [known] = await db()
      .select({ id: financeAccounts.id, balanceDate: financeAccounts.balanceDate })
      .from(financeAccounts)
      .where(and(eq(financeAccounts.simplefinId, acct.id), isNotNull(financeAccounts.historyFetchedAt)));
    if (!known?.balanceDate || known.balanceDate >= start) continue;
    if (acct["balance-date"] * 1000 <= known.balanceDate.getTime()) continue; // still down
    await db().update(financeAccounts).set({ historyFetchedAt: null }).where(eq(financeAccounts.id, known.id));
  }
}

/**
 * A charge still pending after a week settled without this app noticing:
 * read the account's full history, which has the posted charge if there is
 * one and clears the pending copy.
 */
async function flagStuckPending(now: Date) {
  const oldest = new Date(now.getTime() - INITIAL_LOOKBACK_DAYS * DAY).toISOString().slice(0, 10);
  const stuck = new Date(now.getTime() - STUCK_PENDING_DAYS * DAY).toISOString().slice(0, 10);
  const rows = await db()
    .selectDistinct({ id: financeTransactions.accountId })
    .from(financeTransactions)
    .where(
      and(
        eq(financeTransactions.source, "simplefin"),
        eq(financeTransactions.pending, true),
        gte(financeTransactions.postedDate, oldest),
        lt(financeTransactions.postedDate, stuck),
      ),
    );
  if (rows.length === 0) return;
  await db()
    .update(financeAccounts)
    .set({ historyFetchedAt: null })
    .where(
      inArray(
        financeAccounts.id,
        rows.map((x) => x.id),
      ),
    );
}

/** One extra request, only for the accounts in this answer whose full history was never read. */
async function fetchMissingHistory(data: SimplefinAccountSet, fetchIds: (ids: string[]) => Promise<SimplefinAccountSet>) {
  if (data.accounts.length === 0) return null;
  const rows = await db()
    .select({ simplefinId: financeAccounts.simplefinId })
    .from(financeAccounts)
    .where(
      and(
        inArray(
          financeAccounts.simplefinId,
          data.accounts.map((a) => a.id),
        ),
        isNull(financeAccounts.historyFetchedAt),
      ),
    );
  const ids = rows.flatMap((r) => (r.simplefinId ? [r.simplefinId] : []));
  if (ids.length === 0) return null;
  const set = await fetchIds(ids);
  // Never touch other accounts here, even if the bridge ignores the filter.
  return { ...set, accounts: set.accounts.filter((a) => ids.includes(a.id)) };
}

/** Accounts that came back empty stay unmarked: a new connection can take a while to fill. */
async function markHistoryFetched(data: SimplefinAccountSet, now: Date) {
  const ids = data.accounts.filter((a) => a.transactions.length > 0).map((a) => a.id);
  if (ids.length) await db().update(financeAccounts).set({ historyFetchedAt: now }).where(inArray(financeAccounts.simplefinId, ids));
}

function isoDay(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 10);
}

/**
 * An account the bank sync doesn't know yet joins one the household already
 * has, so it keeps its history, picture, owner and rewards setup:
 * - a card added by hand (from a photo) or a CSV account with the same last
 *   four digits, when exactly one unsynced account has them;
 * - otherwise a CSV-only account with no last 4 whose name matches (every
 *   meaningful word of the shorter name in the other), when exactly one does
 *   (Pavel, 2026-11-30: Simplifi imports carry no last 4).
 * Never a bank account with a card.
 */
async function adoptExistingAccount(simplefinId: string, last4: string | null, name: string) {
  const [known] = await db().select({ id: financeAccounts.id }).from(financeAccounts).where(eq(financeAccounts.simplefinId, simplefinId));
  if (known) return;
  const kind = guessAccountKind(name);
  if (last4) {
    const matches = await db()
      .select({ id: financeAccounts.id, kind: financeAccounts.kind })
      .from(financeAccounts)
      .where(and(isNull(financeAccounts.simplefinId), eq(financeAccounts.last4, last4)));
    // A checking account and a card can share last 4 digits: never join a bank account to a card.
    if (matches.length === 1 && kindsCompatible(matches[0].kind, kind)) {
      await db().update(financeAccounts).set({ simplefinId }).where(eq(financeAccounts.id, matches[0].id));
      return;
    }
    if (matches.length > 0) return;
  }
  const unnumbered = await db()
    .select({ id: financeAccounts.id, kind: financeAccounts.kind, bankName: financeAccounts.bankName, displayName: financeAccounts.displayName, officialName: financeAccounts.officialName })
    .from(financeAccounts)
    .where(and(isNull(financeAccounts.simplefinId), isNull(financeAccounts.last4)));
  const bankName = stripAccountNumbers(name);
  const same = unnumbered.filter(
    (a) => kindsCompatible(a.kind, kind) && [a.bankName, a.officialName, a.displayName].some((n) => n && nameSimilarity(n, bankName) === 1),
  );
  if (same.length !== 1) return;
  await db()
    .update(financeAccounts)
    .set({ simplefinId, ...(last4 ? { last4 } : {}) })
    .where(eq(financeAccounts.id, same[0].id));
}

/** `windowStart`: the start-date asked for, so pending rows the bank no longer reports can be told apart from older ones. */
export async function applyAccountSet(data: SimplefinAccountSet, owner: Viewer | "joint" = "joint", windowStart?: Date): Promise<number> {
  let inserted = 0;
  for (const acct of data.accounts) {
    const last4 = extractLast4(acct.name);
    await adoptExistingAccount(acct.id, last4, acct.name);
    const [account] = await db()
      .insert(financeAccounts)
      .values({
        simplefinId: acct.id,
        bankName: stripAccountNumbers(acct.name),
        last4,
        owner,
        institution: acct.org.name ?? acct.org.domain ?? null,
        kind: guessAccountKind(acct.name),
        currency: acct.currency,
        balance: acct.balance,
        balanceDate: new Date(acct["balance-date"] * 1000),
      })
      .onConflictDoUpdate({
        target: financeAccounts.simplefinId,
        // User-owned fields (display name, owner, kind, active) are left alone.
        set: {
          bankName: stripAccountNumbers(acct.name),
          ...(last4 ? { last4 } : {}),
          institution: acct.org.name ?? acct.org.domain ?? null,
          currency: acct.currency,
          balance: acct.balance,
          balanceDate: new Date(acct["balance-date"] * 1000),
        },
      })
      .returning();

    // One balance per account per day, for net worth history.
    await db()
      .insert(financeBalanceSnapshots)
      .values({ accountId: account.id, date: zonedParts(new Date(acct["balance-date"] * 1000), tz()).date, balance: acct.balance })
      .onConflictDoUpdate({ target: [financeBalanceSnapshots.accountId, financeBalanceSnapshots.date], set: { balance: acct.balance } });

    if (acct.transactions.length === 0) continue;

    const rows = acct.transactions.map((t) => {
      const description = [t.payee, t.description].find((s) => s && s.trim()) ?? "Unknown";
      const when = t.posted > 0 ? t.posted : (t.transacted_at ?? t.posted);
      return {
        accountId: account.id,
        source: "simplefin" as const,
        externalId: t.id,
        postedDate: isoDay(when),
        amount: t.amount,
        description: t.description || description,
        merchant: normalizeMerchant(description),
        memo: t.memo?.trim() ? stripAccountNumbers(t.memo.trim(), "") || null : null,
        pending: Boolean(t.pending),
        isTransfer:
          looksLikeTransfer(`${t.description} ${t.payee ?? ""}`, null, normalizeMerchant(description)) ||
          isCardPaymentReceived(account.kind, t.amount, `${t.description} ${t.payee ?? ""}`),
      };
    });

    const earliest = rows.reduce((min, r) => (r.postedDate < min ? r.postedDate : min), rows[0].postedDate);
    if (!account.simplefinStartDate || earliest < account.simplefinStartDate) {
      await db().update(financeAccounts).set({ simplefinStartDate: earliest }).where(eq(financeAccounts.id, account.id));
    }
    // SimpleFIN is the source of truth from its start date on.
    const cutoff = !account.simplefinStartDate || earliest < account.simplefinStartDate ? earliest : account.simplefinStartDate;
    for (let i = 0; i < rows.length; i += 500) {
      // Categories are worked out after the whole set is in (categorizeTransactions).
      const chunk = rows.slice(i, i + 500);
      const result = await db()
        .insert(financeTransactions)
        .values(chunk)
        .onConflictDoUpdate({
          target: [financeTransactions.accountId, financeTransactions.source, financeTransactions.externalId],
          // Pending -> posted can change date/amount; never touch user edits.
          set: {
            postedDate: sql`excluded.posted_date`,
            amount: sql`excluded.amount`,
            pending: sql`excluded.pending`,
            memo: sql`excluded.memo`,
          },
        })
        .returning({ inserted: sql<boolean>`(xmax = 0)` });
      inserted += result.filter((r) => r.inserted).length;
    }

    await replaceCsvRows(account.id, cutoff);

    // Banks often re-issue a pending transaction under a new id once it
    // posts. Pending rows in this window that SimpleFIN no longer reports
    // are stale and would otherwise double-count.
    const asked = windowStart?.toISOString().slice(0, 10);
    const from = asked && asked < earliest ? asked : earliest;
    await db()
      .delete(financeTransactions)
      .where(
        and(
          eq(financeTransactions.accountId, account.id),
          eq(financeTransactions.source, "simplefin"),
          eq(financeTransactions.pending, true),
          gte(financeTransactions.postedDate, from),
          notInArray(
            financeTransactions.externalId,
            rows.map((r) => r.externalId),
          ),
        ),
      );
  }
  await refreshGuessedKinds();
  return inserted;
}

/**
 * Drops the CSV rows bank sync now covers, so history imported earlier never
 * doubles up. Categories, notes, trip links and review answers move to the
 * bank's row for the same charge first.
 */
async function replaceCsvRows(accountId: string, cutoff: string) {
  const covered = await db()
    .select()
    .from(financeTransactions)
    .where(and(eq(financeTransactions.accountId, accountId), eq(financeTransactions.source, "csv"), gte(financeTransactions.postedDate, cutoff)));
  if (covered.length === 0) return;
  const bankRows = await db()
    .select()
    .from(financeTransactions)
    .where(and(eq(financeTransactions.accountId, accountId), eq(financeTransactions.source, "simplefin")));
  const row = (r: (typeof covered)[number]) => ({ id: r.id, date: r.postedDate, amount: r.amount, merchant: r.merchant });
  const bankById = new Map(bankRows.map((r) => [r.id, r]));
  const csvById = new Map(covered.map((r) => [r.id, r]));
  await db().transaction(async (tx) => {
    for (const p of pairCopies(bankRows.map(row), covered.map(row))) await carryOver(tx, bankById.get(p.a)!, csvById.get(p.b)!);
    await tx.delete(financeTransactions).where(
      inArray(
        financeTransactions.id,
        covered.map((r) => r.id),
      ),
    );
  });
}
