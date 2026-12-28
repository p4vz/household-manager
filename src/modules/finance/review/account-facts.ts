import "server-only";
import { desc, eq, inArray, lte, sql } from "drizzle-orm";
import { db } from "@/core/db/client";
import { visibleTo, type Viewer } from "../access";
import {
  ACCOUNT_KIND_LABELS,
  OWNER_LABELS,
  financeAccounts,
  financeCardCatalog,
  financeCardProfiles,
  financeTransactions as t,
  type Owner,
} from "../schema";

/**
 * What a person needs to recognize an account in the Finance review: bank,
 * last 4, owner, type, balance and its latest transactions. Names alone don't
 * do it (two rows can even share one).
 *
 * Holds the last 4 digits, so this is for Finance pages only: never pass it
 * to an AI provider, an assistant, the review's change log or the server logs.
 */

const RECENT = 3;

export type OtherAccount = { name: string; bank: string | null; last4: string | null; owner: string };

export type AccountFacts = {
  accountId: string;
  name: string;
  /** The bank's own name for it. */
  bankName: string;
  /** From the bank feed, else the issuer of the card product it's linked to. Null when neither is known. */
  bank: string | null;
  last4: string | null;
  owner: Owner;
  ownerLabel: string;
  kindLabel: string;
  /** False = imported history only, so the bank and last 4 may never have been recorded. */
  linked: boolean;
  active: boolean;
  balance: number | null;
  currency: string;
  count: number;
  first: string | null;
  last: string | null;
  recent: { date: string; merchant: string; amount: number }[];
  /** The bank reports one card twice and this is the copy. `of` is null when the main account is the other member's. */
  copy: { of: OtherAccount | null } | null;
  /** Accounts that are copies of this one. */
  copies: OtherAccount[];
  /** Other active accounts with the same name that aren't known to be copies. */
  sameName: OtherAccount[];
};

/** Facts for every account the member can see, by account id. */
export async function accountFacts(viewer: Viewer): Promise<Record<string, AccountFacts>> {
  const accounts = await db()
    .select({ account: financeAccounts, issuer: financeCardCatalog.issuer })
    .from(financeAccounts)
    .leftJoin(financeCardProfiles, eq(financeCardProfiles.accountId, financeAccounts.id))
    .leftJoin(financeCardCatalog, eq(financeCardCatalog.id, financeCardProfiles.catalogProductId))
    .where(visibleTo(viewer));
  if (!accounts.length) return {};
  const ids = accounts.map((r) => r.account.id);

  const ranked = db()
    .select({
      accountId: t.accountId,
      date: t.postedDate,
      merchant: t.merchant,
      amount: t.amount,
      rank: sql<number>`row_number() over (partition by ${t.accountId} order by ${t.postedDate} desc, ${t.createdAt} desc, ${t.id})`.as("rank"),
    })
    .from(t)
    .where(inArray(t.accountId, ids))
    .as("ranked");
  const [totals, recent] = await Promise.all([
    db()
      .select({
        accountId: t.accountId,
        count: sql<number>`count(*)::int`,
        first: sql<string>`min(${t.postedDate})::text`,
        last: sql<string>`max(${t.postedDate})::text`,
      })
      .from(t)
      .where(inArray(t.accountId, ids))
      .groupBy(t.accountId),
    db().select().from(ranked).where(lte(ranked.rank, RECENT)).orderBy(desc(ranked.date), ranked.rank),
  ]);

  const nameOf = (a: (typeof accounts)[number]["account"]) => a.displayName ?? a.bankName;
  const key = (a: (typeof accounts)[number]["account"]) => nameOf(a).trim().toLowerCase();
  const isCopy = (a: (typeof accounts)[number]["account"]) => Boolean(a.mirrorOfId) && !a.mirrorDismissed;
  const other = ({ account: a, issuer }: (typeof accounts)[number]): OtherAccount => ({
    name: nameOf(a),
    bank: a.institution ?? issuer,
    last4: a.last4,
    owner: OWNER_LABELS[a.owner],
  });

  return Object.fromEntries(
    accounts.map(({ account: a, issuer }) => {
      const total = totals.find((x) => x.accountId === a.id);
      const main = isCopy(a) ? accounts.find((x) => x.account.id === a.mirrorOfId) : undefined;
      const copies = accounts.filter((x) => isCopy(x.account) && x.account.mirrorOfId === a.id);
      const related = new Set([a.id, a.mirrorOfId, ...copies.map((x) => x.account.id)]);
      const facts: AccountFacts = {
        accountId: a.id,
        name: nameOf(a),
        bankName: a.bankName,
        bank: a.institution ?? issuer,
        last4: a.last4,
        owner: a.owner,
        ownerLabel: OWNER_LABELS[a.owner],
        kindLabel: ACCOUNT_KIND_LABELS[a.kind],
        linked: Boolean(a.simplefinId),
        active: a.active,
        balance: a.balance,
        currency: a.currency,
        count: total?.count ?? 0,
        first: total?.first ?? null,
        last: total?.last ?? null,
        recent: recent.filter((r) => r.accountId === a.id).map(({ date, merchant, amount }) => ({ date, merchant, amount })),
        copy: isCopy(a) ? { of: main ? other(main) : null } : null,
        copies: copies.map(other),
        sameName: accounts.filter((x) => x.account.active && !related.has(x.account.id) && key(x.account) === key(a)).map(other),
      };
      return [a.id, facts];
    }),
  );
}
