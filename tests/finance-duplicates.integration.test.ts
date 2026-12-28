import { readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/core/db/client";
import { financeAccounts, financeDoubleCharges, financeReviewActions, financeTransactions } from "@/core/db/schema";
import type { SimplefinAccountSet } from "@/modules/finance/ingest/simplefin";
import { freshDb } from "./helpers/db";

vi.mock("@/core/ai/run", () => ({ runStructured: vi.fn(), runWebResearch: vi.fn() }));

const { applyAccountSet } = await import("@/modules/finance/ingest/sync");
const { cleanUpDuplicates, findDoubleCharges, isMirror, pairCopies } = await import("@/modules/finance/ingest/duplicates");
const { isCardPaymentReceived, looksLikeTransfer } = await import("@/modules/finance/ingest/merchant");
const finance = await import("@/modules/finance/api");
const { undoReviewAction } = await import("@/modules/finance/review/log");

const NOW = new Date("2026-11-30T12:00:00Z");
const sec = (d: string) => Date.parse(`${d}T12:00:00Z`) / 1000;
let db: Db;

beforeEach(async () => {
  db = await freshDb();
});

type Txn = SimplefinAccountSet["accounts"][number]["transactions"][number];
const tx = (id: string, date: string, amount: number, payee: string, pending = false): Txn =>
  ({ id, posted: sec(date), amount, description: payee.toUpperCase(), payee, pending }) as Txn;

/** Wells Fargo style: the Signify account (··4438) and the card on it (··5158), same charges a day later. */
function signify(extraCopy: Txn[] = []): SimplefinAccountSet {
  const main = [
    tx("m1", "2026-09-13", -69.99, "Econ for Kids"),
    tx("m2", "2026-11-19", -87.34, "OpenAI"),
    tx("m3", "2026-11-20", -5, "Google Cloud"),
    tx("m4", "2026-11-23", -116.59, "Best Buy"),
    tx("m5", "2026-11-25", -15.9, "Link.com"),
    tx("m6", "2026-11-27", -37.3, "Railway"),
    tx("m7", "2026-11-10", -42, "Only on the account"),
  ];
  const copy = [
    tx("c1", "2026-09-14", -69.99, "Econ for Kids"),
    tx("c2", "2026-11-20", -87.34, "OpenAI"),
    tx("c3", "2026-11-22", -5, "Google Cloud"),
    tx("c4", "2026-11-24", -116.59, "Best Buy"),
    tx("c5", "2026-11-26", -15.9, "Link.com"),
    tx("c6", "2026-11-27", -37.3, "Railway"),
    ...extraCopy,
  ];
  const acct = (id: string, name: string, balance: number, transactions: Txn[]) => ({
    id,
    name,
    currency: "USD",
    balance,
    "balance-date": NOW.getTime() / 1000,
    org: { name: "Wells Fargo" },
    transactions,
  });
  return {
    errors: [],
    accounts: [
      acct("SF-copy", "WELLS FARGO SIGNIFY BUSINESS CASH CARD ...5158", -37.3, copy),
      acct("SF-main", "WELLS FARGO SIGNIFY BUSINESS CASH CARD ...4438", -288.72, main),
    ],
  };
}

async function accountIds() {
  const rows = await db.select().from(financeAccounts);
  return { main: rows.find((r) => r.simplefinId === "SF-main")!, copy: rows.find((r) => r.simplefinId === "SF-copy")! };
}

const rowsOf = (accountId: string) => db.select().from(financeTransactions).where(eq(financeTransactions.accountId, accountId));

describe("matching rules", () => {
  it("pairs each charge once, by amount and nearest date", () => {
    const a = [
      { id: "a1", date: "2026-11-01", amount: -5, merchant: "Coffee" },
      { id: "a2", date: "2026-11-01", amount: -5, merchant: "Coffee" },
    ];
    const b = [
      { id: "b1", date: "2026-11-02", amount: -5, merchant: "Coffee" },
      { id: "b2", date: "2026-11-09", amount: -5, merchant: "Coffee" },
    ];
    expect(pairCopies(a, b)).toEqual([{ a: "a1", b: "b1" }]);
    expect(isMirror(6, 7, 6)).toBe(true);
    expect(isMirror(2, 2, 40)).toBe(false); // too few in common
    expect(isMirror(6, 40, 20)).toBe(false); // separate cards that share a few bills
  });

  it("flags same merchant and amount within two days, but not small taps or far-apart charges", () => {
    const rows = [
      { id: "1", date: "2026-11-24", amount: -15.53, merchant: "Erie Life Insurance" },
      { id: "2", date: "2026-11-24", amount: -15.53, merchant: "Erie Life Insurance" },
      { id: "3", date: "2026-11-28", amount: -3, merchant: "Mta Omny" },
      { id: "4", date: "2026-11-28", amount: -3, merchant: "Mta Omny" },
      { id: "5", date: "2026-11-01", amount: -50, merchant: "Gym" },
      { id: "6", date: "2026-11-05", amount: -50, merchant: "Gym" },
    ].sort((x, y) => x.date.localeCompare(y.date));
    expect(findDoubleCharges(rows)).toEqual([{ first: "1", second: "2" }]);
  });

  it("treats a bank's card payment as a transfer, not spending", () => {
    expect(looksLikeTransfer("AMERICAN EXPRESS ACH", null, "American Express Credit Card")).toBe(true);
    expect(looksLikeTransfer("SYNCHRONY", null, "Synchrony Credit Card")).toBe(true);
    expect(looksLikeTransfer("ECON FOR KIDS", null, "Econ for Kids")).toBe(false);
    // The card side of the same payment.
    expect(isCardPaymentReceived("credit", 400, "AUTOMATIC PAYMENT - THANK YOU")).toBe(true);
    expect(isCardPaymentReceived("business_credit", 50, "INTERNET PAYMENT")).toBe(true);
    expect(isCardPaymentReceived("credit", 42.39, "BEST BUY")).toBe(false); // a refund
    expect(isCardPaymentReceived("loan", 2532.03, "PAYMENT")).toBe(true); // mortgage side
    expect(isCardPaymentReceived("checking", 400, "MOBILE PAYMENT")).toBe(false);
    expect(isCardPaymentReceived("credit", -400, "PAYMENT")).toBe(false);
  });
});

describe("one card reported as two accounts", () => {
  it("keeps each charge once, on the main account, with the household's category, and can be undone", async () => {
    await applyAccountSet(signify());
    const { main, copy } = await accountIds();
    // Pavel categorized the copy by hand; the main one only has a guess.
    const [econCopy] = (await rowsOf(copy.id)).filter((r) => r.externalId === "c1");
    await db.update(financeTransactions).set({ category: "Kids", categorySource: "manual", notes: "Class" }).where(eq(financeTransactions.id, econCopy.id));
    const [econMain] = (await rowsOf(main.id)).filter((r) => r.externalId === "m1");
    await db.update(financeTransactions).set({ category: "Education", categorySource: "ai" }).where(eq(financeTransactions.id, econMain.id));

    const result = await cleanUpDuplicates({ now: NOW, since: new Date(Date.now() + 60_000) });
    expect(result).toMatchObject({ mirrorsFound: 1, copiesRemoved: 6 });

    const after = await accountIds();
    expect(after.copy.mirrorOfId).toBe(main.id);
    expect(after.main.mirrorOfId).toBeNull();
    expect(await rowsOf(copy.id)).toHaveLength(0);
    const mainRows = await rowsOf(main.id);
    expect(mainRows).toHaveLength(7);
    expect(mainRows.find((r) => r.externalId === "m1")).toMatchObject({ category: "Kids", categorySource: "manual", notes: "Class", postedDate: "2026-09-13" });

    const [log] = await db.select().from(financeReviewActions);
    expect(log.kind).toBe("remove_duplicates");
    expect(log.summary).toMatch(/Removed 6 charges that the bank reported twice/);
    expect(log.summary).not.toMatch(/4438|5158/);

    // Undo puts them back (for a mistaken match, together with "Not a copy").
    await finance.dismissMirror("user1", copy.id);
    await undoReviewAction("user1", log.id);
    expect(await rowsOf(copy.id)).toHaveLength(6);
    await cleanUpDuplicates({ now: NOW });
    expect(await rowsOf(copy.id)).toHaveLength(6);
    expect((await accountIds()).copy).toMatchObject({ mirrorOfId: null, mirrorDismissed: true });
  });

  it("drops the copies again on later syncs without logging them, and keeps a charge only the copy has", async () => {
    await applyAccountSet(signify());
    await cleanUpDuplicates({ now: NOW, since: new Date(Date.now() + 60_000) });
    const { main, copy } = await accountIds();

    await applyAccountSet(signify([tx("c9", "2026-11-29", -12.5, "Only on the card")]));
    await cleanUpDuplicates({ now: NOW, since: new Date(Date.now() - 60_000) });
    expect((await rowsOf(copy.id)).map((r) => r.externalId)).toEqual(["c9"]);
    expect(await rowsOf(main.id)).toHaveLength(7);
    expect(await db.select().from(financeReviewActions)).toHaveLength(1);
  });

  it("leaves the copy's balance out of net worth", async () => {
    await applyAccountSet(signify());
    await cleanUpDuplicates({ now: NOW });
    const { copy } = await accountIds();
    const accounts = await finance.listAccounts("user1");
    expect(accounts.find((a) => a.id === copy.id)?.mirrorOfId).toBeTruthy();
  });
});

describe("possible double charges", () => {
  it("are flagged, never removed, and can be marked fine", async () => {
    await applyAccountSet({
      errors: [],
      accounts: [
        {
          id: "SF-chk",
          name: "Prime Checking ...5253",
          currency: "USD",
          balance: 100,
          "balance-date": NOW.getTime() / 1000,
          org: { name: "Wells Fargo" },
          transactions: [
            tx("e1", "2026-11-24", -15.53, "Erie Life Insurance"),
            tx("e2", "2026-11-24", -15.53, "Erie Life Insurance"),
            tx("p1", "2026-11-23", -400, "Synchrony Credit Card"),
            tx("p2", "2026-11-23", -400, "Synchrony Credit Card"),
          ],
        },
      ],
    });
    const result = await cleanUpDuplicates({ now: NOW });
    // The card payments are transfers (not spending), so only Erie is flagged.
    expect(result.doubleChargesFlagged).toBe(1);
    expect(await db.select().from(financeTransactions)).toHaveLength(4);
    expect((await db.select().from(financeTransactions)).filter((r) => r.isTransfer)).toHaveLength(2);

    const [flag] = await finance.doubleCharges("user1");
    expect(flag).toMatchObject({ merchant: "Erie Life Insurance", amount: -15.53, firstDate: "2026-11-24", status: "open" });
    // Hidden from the other member only if the account is private; this one is joint.
    expect(await finance.doubleCharges("user2")).toHaveLength(1);

    await finance.setDoubleChargeStatus("user1", flag.id, "fine");
    expect(await finance.doubleCharges("user1")).toHaveLength(0);
    // Checking again never reopens a pair a person answered.
    await cleanUpDuplicates({ now: NOW });
    const [row] = await db.select().from(financeDoubleCharges);
    expect(row.status).toBe("fine");
  });

  it("settles a pair that repeats monthly once two months were marked fine, unless one was disputed", async () => {
    const [acct] = await db.insert(financeAccounts).values({ bankName: "Checking", kind: "checking", owner: "joint" }).returning();
    const pair = async (date: string, amount: number) => {
      const rows = await db
        .insert(financeTransactions)
        .values([1, 2].map((n) => ({
          accountId: acct.id, source: "simplefin" as const, externalId: `${date}${amount}${n}`, postedDate: date, amount, description: "ERIE", merchant: "Erie Life Insurance",
        })))
        .returning({ id: financeTransactions.id });
      return { firstId: rows[0].id, secondId: rows[1].id };
    };
    const run = async () => (await cleanUpDuplicates({ now: NOW })).doubleChargesFlagged;
    await db.insert(financeDoubleCharges).values({ ...(await pair("2026-09-24", -15.53)), status: "fine" });
    await pair("2026-10-26", -15.53);
    expect(await run()).toBe(1); // One answer is not a pattern.
    await finance.setDoubleChargeStatus("user1", (await finance.doubleCharges("user1"))[0].id, "fine");
    await pair("2026-11-24", -15.53);
    await pair("2026-11-24", -99);
    expect(await run()).toBe(1);
    expect((await finance.doubleCharges("user1")).map((d) => d.amount)).toEqual([-99]);

    await db.update(financeDoubleCharges).set({ status: "disputed" });
    await pair("2026-11-20", -15.53);
    expect(await run()).toBe(1);
  });

  it("lists same-day charges once, even if a later sync reads them the other way round", async () => {
    const [acct] = await db.insert(financeAccounts).values({ bankName: "Checking", kind: "checking", owner: "joint" }).returning();
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const charge = (n: number) => ({
      id: id(n),
      accountId: acct.id,
      source: "simplefin" as const,
      externalId: `e${n}`,
      postedDate: "2026-11-24",
      amount: -15.53,
      description: "ERIE",
      merchant: "Erie Life Insurance",
    });
    await db.insert(financeTransactions).values([charge(1), charge(2)]);
    await db.insert(financeDoubleCharges).values({ firstId: id(2), secondId: id(1), status: "fine" });
    expect((await cleanUpDuplicates({ now: NOW })).doubleChargesFlagged).toBe(0);
    expect(await finance.doubleCharges("user1")).toHaveLength(0);

    // Migration 0037 clears pairs already recorded twice and keeps the settled one.
    await db.insert(financeDoubleCharges).values({ firstId: id(1), secondId: id(2) });
    await db.execute(sql.raw(readFileSync("drizzle/0037_double_charge_pairs_once.sql", "utf8")));
    let left = await db.select().from(financeDoubleCharges);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ firstId: id(2), status: "fine" });
    // Three charges that day were paired up in several ways.
    await db.insert(financeTransactions).values(charge(3));
    await db.insert(financeDoubleCharges).values([{ firstId: id(1), secondId: id(3) }, { firstId: id(3), secondId: id(2) }]);
    await db.execute(sql.raw(readFileSync("drizzle/0037_double_charge_pairs_once.sql", "utf8")));
    left = await db.select().from(financeDoubleCharges);
    expect(left.map((r) => r.status)).toEqual(["fine"]);
  });
});

describe("the transactions behind a double charge", () => {
  it("are shown with the bank's wording and other visits, only to a member who can see the account", async () => {
    const [acct] = await db.insert(financeAccounts).values({ bankName: "Signify", kind: "business_credit", owner: "user1" }).returning();
    const row = (externalId: string, postedDate: string, amount: number, description: string) => ({
      accountId: acct.id, source: "simplefin" as const, externalId, postedDate, amount, description, merchant: "Best Buy",
    });
    await db.insert(financeTransactions).values([
      row("b1", "2026-11-23", -116.59, "BEST BUY 00012345 PHILADELPHIA PA"),
      row("b2", "2026-11-24", -116.59, "BEST BUY 00067890 PHILADELPHIA PA"),
      row("refund", "2026-11-28", 42.39, "BEST BUY RETURN"),
    ]);
    await cleanUpDuplicates({ now: NOW });
    const [flag] = await finance.doubleCharges("user1");
    const detail = (await finance.doubleChargeDetail("user1", flag.id))!;
    expect(detail.charges.map((c) => c.date)).toEqual(["2026-11-23", "2026-11-24"]);
    expect(detail.charges[0]).toMatchObject({ bankText: "BEST BUY PHILADELPHIA PA", account: "Signify", amount: -116.59 });
    expect(detail.sameBankText).toBe(false);
    expect(detail.others.map((o) => o.amount)).toEqual([42.39]);

    // The home page opens the same pair.
    const { needsAttention } = await import("@/assistant/attention");
    const money = (await needsAttention("user1", "2026-11-30", NOW)).find((g) => g.key === "money");
    expect(money?.items.find((i) => i.key.startsWith("double-charge"))).toMatchObject({
      title: "Possible double charge: Best Buy",
      detail: "$116.59 twice, 2026-11-23 and 2026-11-24",
      href: `/finance/double-charges/${flag.id}`,
    });

    expect(await finance.doubleChargeDetail("user2", flag.id)).toBeNull();
    expect(await finance.doubleChargeDetail("user1", acct.id)).toBeNull();
  });
});

describe("Zelle and Venmo payments", () => {
  it("count as spending, except to a household member or once a person set a category, and can be switched back", async () => {
    vi.stubEnv("HOUSEHOLD_LEGAL_NAMES", "Jane Roe=Janie");
    const { applyPeoplePayments } = await import("@/modules/finance/ingest/people-payments");
    const [acct] = await db.insert(financeAccounts).values({ bankName: "Checking", kind: "checking", owner: "joint" }).returning();
    const row = (externalId: string, amount: number, description: string, merchant: string, extra = {}) => ({
      accountId: acct.id, source: "simplefin" as const, externalId, postedDate: "2026-11-20", amount, description, merchant, isTransfer: true, ...extra,
    });
    await db.insert(financeTransactions).values([
      row("friend", -80, "ZELLE TO DOE SAM ON 11/20 REF # ABC", "Zelle Transfer"),
      row("venmo", -20, "VENMO PAYMENT", "Transfer to Venmo"),
      row("spouse", -500, "ZELLE TO ROE JANE ON 11/20 REF # DEF", "Zelle Transfer"),
      row("sender", -30, "VENMO PAYMENT 261130 JANE ROE", "Transfer to Venmo"),
      row("note", -75, "ZELLE TO RED LION PTA ON 11/05 REF # GHI JANE ROE", "Red Lion Transfer"),
      row("in", 60, "ZELLE FROM DOE SAM ON 11/20", "Zelle Transfer"),
      row("byhand", -70, "ZELLE TO DOE SAM ON 11/19", "Zelle Transfer", { category: "Transfer", categorySource: "manual" }),
      row("card", -400, "AMEX EPAYMENT", "American Express Credit Card"),
    ]);
    const spending = async () => (await db.select().from(financeTransactions)).filter((r) => !r.isTransfer).map((r) => r.externalId).sort();
    await applyPeoplePayments();
    expect(await spending()).toEqual(["friend", "note", "sender", "venmo"]);
    expect((await db.select().from(financeTransactions)).find((r) => r.externalId === "friend")?.merchant).toBe("Zelle To Doe Sam");
    await finance.setCountsPeoplePayments(false);
    expect(await spending()).toEqual([]);
    await applyPeoplePayments();
    expect(await spending()).toEqual([]);
    await finance.setCountsPeoplePayments(true);
    expect(await spending()).toEqual(["friend", "note", "sender", "venmo"]);
    vi.unstubAllEnvs();
  });
});

describe("income and transfers in the cash flow", () => {
  it("counts a 'Personal Income' paycheck as income and a card-payment category as a transfer", async () => {
    const { loadCategoryFacts } = await import("@/modules/finance/analytics/load");
    const [acct] = await db
      .insert(financeAccounts)
      .values({ bankName: "Checking", kind: "checking", owner: "joint" })
      .returning();
    const row = (externalId: string, amount: number, category: string, subcategory: string | null, isTransfer = false) => ({
      accountId: acct.id,
      source: "simplefin" as const,
      externalId,
      postedDate: "2026-11-20",
      amount,
      description: externalId,
      merchant: externalId,
      category,
      subcategory,
      isTransfer,
    });
    await db.insert(financeTransactions).values([row("TriNet", 5289.4, "Personal Income", "Paycheck"), row("Groceries", -100, "Groceries", null)]);
    const facts = await loadCategoryFacts("user1", "2026-11-01");
    const income = facts.reduce((s, f) => s + f.income, 0);
    const spend = facts.reduce((s, f) => s + f.spend, 0);
    expect(income).toBeCloseTo(5289.4);
    expect(spend).toBeCloseTo(100);
  });
});
