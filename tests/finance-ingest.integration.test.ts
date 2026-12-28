import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/core/db/client";
import { financeAccounts, financeTransactions } from "@/core/db/schema";
import { open, seal } from "@/core/secrets/secret-box";
import { commitCsvImport, disconnectSimplefin, listAccounts, previewCsvImport, syncSimplefinNow, syncStatus } from "@/modules/finance/api";
import { getAccessUrl, storeAccessUrl } from "@/modules/finance/ingest/credentials";
import type { SimplefinAccountSet } from "@/modules/finance/ingest/simplefin";
import { syncSimplefin } from "@/modules/finance/ingest/sync";
import { freshDb } from "./helpers/db";

const day = (iso: string) => Date.parse(`${iso}T12:00:00Z`) / 1000;

function bankData(txns: { id: string; date: string; amount: string; desc: string; pending?: boolean }[]): SimplefinAccountSet {
  return {
    errors: ["Connection to Chase may need attention"],
    accounts: [
      {
        id: "ACT-1",
        name: "Sapphire Preferred",
        currency: "USD",
        balance: -1234.56,
        "balance-date": day("2026-11-20"),
        org: { name: "Chase" },
        transactions: txns.map((t) => ({
          id: t.id,
          posted: t.pending ? 0 : day(t.date),
          transacted_at: day(t.date),
          amount: Number(t.amount),
          description: t.desc,
          pending: t.pending,
        })),
      },
    ],
  };
}

let db: Db;
beforeEach(async () => {
  db = await freshDb();
  vi.stubEnv("AUTH_SECRET", "x".repeat(44));
  vi.stubEnv("SIMPLEFIN_ACCESS_URL", "https://u:p@bridge.simplefin.org/simplefin");
});

describe("SimpleFIN sync", () => {
  it("creates accounts, dedupes by transaction id, and keeps user edits", async () => {
    const data = bankData([
      { id: "T1", date: "2026-11-01", amount: "-12.00", desc: "SQ *BLUE BOTTLE" },
      { id: "T2", date: "2026-11-02", amount: "-40.00", desc: "SHELL OIL 1234" },
    ]);
    const first = await syncSimplefin({ trigger: "setup", now: new Date("2026-11-20T12:00:00Z"), fetcher: async () => data });
    expect(first).toMatchObject({ status: "ok", inserted: 2, accounts: 1 });

    const [acct] = await listAccounts("user1");
    expect(acct).toMatchObject({ bankName: "Sapphire Preferred", institution: "Chase", kind: "credit" });
    await db.update(financeAccounts).set({ displayName: "Alex's Sapphire", owner: "user1" }).where(eq(financeAccounts.id, acct.id));

    // Too soon: refused without calling the bank.
    const fetcher = vi.fn(async () => data);
    expect(await syncSimplefin({ trigger: "cron", now: new Date("2026-11-20T14:00:00Z"), fetcher })).toMatchObject({ status: "skipped" });
    expect(fetcher).not.toHaveBeenCalled();

    const second = await syncSimplefin({ trigger: "cron", now: new Date("2026-11-21T00:00:00Z"), fetcher });
    expect(second).toMatchObject({ status: "ok", inserted: 0 });
    const [after] = await listAccounts("user1");
    expect(after).toMatchObject({ displayName: "Alex's Sapphire", owner: "user1" });
    expect(await db.select().from(financeTransactions)).toHaveLength(2);
  });

  it("drops a pending transaction that reappears under a new id", async () => {
    await syncSimplefin({
      trigger: "setup",
      now: new Date("2026-11-20T12:00:00Z"),
      fetcher: async () => bankData([{ id: "P1", date: "2026-11-19", amount: "-9.99", desc: "NETFLIX", pending: true }]),
    });
    await syncSimplefin({
      trigger: "cron",
      now: new Date("2026-11-21T00:00:00Z"),
      fetcher: async () => bankData([{ id: "F1", date: "2026-11-19", amount: "-9.99", desc: "NETFLIX" }]),
    });
    const rows = await db.select().from(financeTransactions);
    expect(rows.map((r) => r.externalId)).toEqual(["F1"]);
  });
});

describe("pending charges that settle", () => {
  it("drops the pending copy even when the posted charge is the account's only recent one", async () => {
    const at = (now: string, txns: Parameters<typeof bankData>[0]) =>
      syncSimplefin({ trigger: "cron", now: new Date(now), fetcher: async () => bankData(txns) });
    await at("2026-11-15T12:00:00Z", [{ id: "P1", date: "2026-11-15", amount: "-147.34", desc: "CUBESMART", pending: true }]);
    await at("2026-11-17T12:00:00Z", [{ id: "F1", date: "2026-11-17", amount: "-147.34", desc: "CUBESMART" }]);
    expect((await db.select().from(financeTransactions)).map((r) => r.externalId)).toEqual(["F1"]);
  });

  it("reads the full history when a charge has been pending for over a week", async () => {
    const posted = [
      { id: "F0", date: "2026-10-01", amount: "-5.00", desc: "COFFEE" },
      { id: "F1", date: "2026-11-03", amount: "-98.16", desc: "HOTEL" },
    ];
    await syncSimplefin({ trigger: "setup", now: new Date("2026-11-12T12:00:00Z"), fetcher: async () => bankData([posted[0]]) });
    const [acct] = await listAccounts("user1");
    await db.insert(financeTransactions).values({
      accountId: acct.id, source: "simplefin", externalId: "P1", postedDate: "2026-11-01", amount: -98.16, description: "HOTEL", merchant: "Hotel", pending: true,
    });
    const fetcher = vi.fn(async (_u: string, _s: Date, _e: Date, ids?: string[]) => bankData(ids ? posted : [{ id: "F2", date: "2026-11-19", amount: "-1.00", desc: "GUM" }]));
    await syncSimplefin({ trigger: "cron", now: new Date("2026-11-20T12:00:00Z"), fetcher });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect((await db.select().from(financeTransactions)).map((r) => r.externalId).sort()).toEqual(["F0", "F1", "F2"]);
    await syncSimplefin({ trigger: "cron", now: new Date("2026-11-21T12:00:00Z"), fetcher });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});

describe("history for newly connected accounts", () => {
  const card = (id: string, name: string, balanceDate: string, txns: [string, string, number][]) => ({
    id,
    name,
    currency: "USD",
    balance: -10,
    "balance-date": day(balanceDate),
    org: { name: "Bank" },
    transactions: txns.map(([tid, date, amount]) => ({ id: tid, posted: day(date), amount, description: "GROCER" })),
  });
  const isoOf = (d: Date) => d.toISOString().slice(0, 10);
  /** A bridge that honours start-date and the account filter. */
  const bridge = (accounts: ReturnType<typeof card>[]) =>
    vi.fn(async (_url: string, start: Date, _end: Date, ids?: string[]) => ({
      errors: [],
      accounts: accounts
        .filter((a) => !ids || ids.includes(a.id))
        .map((a) => ({ ...a, transactions: a.transactions.filter((t) => t.posted * 1000 >= start.getTime()) })),
    }));
  const ids = async () => (await db.select().from(financeTransactions)).map((r) => r.externalId).sort();

  it("reads about 90 days for a bank added later, once, and only for that bank", async () => {
    const old = card("OLD", "Checking", "2026-12-28", [["o1", "2026-12-20", -5]]);
    await syncSimplefin({ trigger: "setup", now: new Date("2026-12-28T12:00:00Z"), fetcher: bridge([old]) });

    const added = card("NEW", "Amex Gold", "2026-12-29", [["n1", "2026-10-15", -20], ["n2", "2026-12-27", -30]]);
    const second = bridge([old, added]);
    expect(await syncSimplefin({ trigger: "manual", now: new Date("2026-12-29T12:00:00Z"), fetcher: second })).toMatchObject({ status: "ok", inserted: 2 });
    expect(await ids()).toEqual(["n1", "n2", "o1"]);
    expect(second).toHaveBeenCalledTimes(2);
    expect(second.mock.calls[1][3]).toEqual(["NEW"]);
    expect(isoOf(second.mock.calls[1][1])).toBe("2026-10-01");

    const third = bridge([old, added]);
    await syncSimplefin({ trigger: "manual", now: new Date("2026-12-30T12:00:00Z"), fetcher: third });
    expect(third).toHaveBeenCalledTimes(1);
  });

  it("fills the hole when a broken connection comes back", async () => {
    const at = (balanceDate: string, txns: [string, string, number][]) => bridge([card("A", "Visa", balanceDate, txns)]);
    await syncSimplefin({ trigger: "setup", now: new Date("2026-11-01T12:00:00Z"), fetcher: at("2026-11-01", [["a1", "2026-10-30", -1]]) });
    // Down: the balance date stands still while syncs keep running.
    const down = at("2026-11-01", [["a1", "2026-10-30", -1]]);
    await syncSimplefin({ trigger: "cron", now: new Date("2026-11-19T12:00:00Z"), fetcher: down });
    expect(down).toHaveBeenCalledTimes(1);
    await syncSimplefin({ trigger: "cron", now: new Date("2026-11-20T12:00:00Z"), fetcher: at("2026-11-20", [["a1", "2026-10-30", -1], ["a2", "2026-11-05", -2], ["a3", "2026-11-19", -3]]) });
    expect(await ids()).toEqual(["a1", "a2", "a3"]);
  });

  it("keeps recent transactions and retries when the history request fails", async () => {
    await syncSimplefin({ trigger: "setup", now: new Date("2026-11-20T12:00:00Z"), fetcher: bridge([]) });
    const accounts = [card("NEW", "Amex Gold", "2026-11-21", [["n1", "2026-09-15", -20], ["n2", "2026-11-20", -30]])];
    const ok = bridge(accounts);
    const flaky = vi.fn(async (url: string, start: Date, end: Date, only?: string[]) => {
      if (only) throw new Error("SimpleFIN request failed (500).");
      return ok(url, start, end);
    });
    const result = await syncSimplefin({ trigger: "cron", now: new Date("2026-11-21T12:00:00Z"), fetcher: flaky });
    expect(result).toMatchObject({ status: "ok", messages: [expect.stringContaining("older transactions")] });
    expect(await ids()).toEqual(["n2"]);
    await syncSimplefin({ trigger: "cron", now: new Date("2026-11-22T12:00:00Z"), fetcher: bridge(accounts) });
    expect(await ids()).toEqual(["n1", "n2"]);
  });
});

const CSV = `account,state,postedOn,payee,category,amount
Chase Sapphire,cleared,2026-07-01,Whole Foods,Food & Dining: Groceries,-80.00
Chase Sapphire,cleared,2026-08-01,Blue Bottle,Food & Dining: Coffee Shops,-6.00
Chase Sapphire,cleared,2026-11-01,Blue Bottle,Food & Dining: Coffee Shops,-12.00
Old Savings,cleared,2020-01-01,Interest,Income: Interest,1.23
`;

describe("Simplifi CSV import", () => {
  it("imports history only before the SimpleFIN start date, and re-imports are no-ops", async () => {
    await syncSimplefin({
      trigger: "setup",
      now: new Date("2026-11-20T12:00:00Z"),
      fetcher: async () => bankData([{ id: "T1", date: "2026-09-01", amount: "-12.00", desc: "BLUE BOTTLE" }]),
    });
    const preview = await previewCsvImport("user1", CSV);
    expect(preview.accounts.map((a) => [a.name, a.rows])).toEqual([
      ["Chase Sapphire", 3],
      ["Old Savings", 1],
    ]);
    const [sapphire] = await listAccounts("user1");

    const mapping = { "Chase Sapphire": sapphire.id, "Old Savings": "new" };
    const result = await commitCsvImport("user1", CSV, mapping);
    expect(result).toMatchObject({ inserted: 3, coveredBySimplefin: 1, alreadyPresent: 0 });

    const again = await commitCsvImport("user1", CSV, { "Chase Sapphire": sapphire.id, "Old Savings": "skip" });
    expect(again).toMatchObject({ inserted: 0, alreadyPresent: 2 });

    // Category rules learned from history now apply to synced rows.
    await syncSimplefin({
      trigger: "cron",
      now: new Date("2026-11-21T12:00:00Z"),
      fetcher: async () => bankData([{ id: "T9", date: "2026-11-21", amount: "-5.00", desc: "BLUE BOTTLE" }]),
    });
    const [t9] = await db.select().from(financeTransactions).where(eq(financeTransactions.externalId, "T9"));
    expect(t9).toMatchObject({ category: "Food & Dining", subcategory: "Coffee Shops" });
  });

  it("removes CSV rows that a later SimpleFIN link covers", async () => {
    const preview = await previewCsvImport("user1", CSV);
    expect(preview.accounts[0].suggestedAccountId).toBeNull();
    await commitCsvImport("user1", CSV, { "Chase Sapphire": "new", "Old Savings": "skip" });
    const [csvAcct] = await listAccounts("user1");
    await db.update(financeTransactions).set({ category: "Gifts", subcategory: null, categorySource: "manual", notes: "for mom" }).where(eq(financeTransactions.postedDate, "2026-08-01"));
    // Simulate linking: the user maps SimpleFIN onto the CSV account.
    await db.update(financeAccounts).set({ simplefinId: "ACT-1" }).where(eq(financeAccounts.id, csvAcct.id));
    await syncSimplefin({
      trigger: "setup",
      now: new Date("2026-11-20T12:00:00Z"),
      fetcher: async () => bankData([{ id: "T1", date: "2026-08-01", amount: "-6.00", desc: "BLUE BOTTLE" }]),
    });
    const rows = await db.select().from(financeTransactions);
    expect(rows.map((r) => `${r.source}:${r.postedDate}`).sort()).toEqual(["csv:2026-07-01", "simplefin:2026-08-01"]);
    // The person's category and note moved to the bank's row.
    expect(rows.find((r) => r.source === "simplefin")).toMatchObject({ category: "Gifts", categorySource: "manual", notes: "for mom" });
  });
});

describe("SimpleFIN credentials", () => {
  it("are stored encrypted and read back", async () => {
    vi.stubEnv("SIMPLEFIN_ACCESS_URL", "");
    await storeAccessUrl("https://user:secret@bridge.simplefin.org/simplefin");
    expect(await getAccessUrl()).toBe("https://user:secret@bridge.simplefin.org/simplefin");
    const sealed = seal("hello");
    expect(sealed).not.toContain("hello");
    expect(open(sealed)).toBe("hello");
    expect(() => open(sealed.replace(/.$/, (c) => (c === "A" ? "B" : "A")))).toThrow();
  });
});

describe("SimpleFIN from Settings", () => {
  it("Sync now waits 15 minutes; a new connection always syncs", async () => {
    const data = bankData([{ id: "T1", date: "2026-11-01", amount: "-12.00", desc: "SQ *BLUE BOTTLE" }]);
    const fetcher = vi.fn(async () => data);
    await syncSimplefin({ trigger: "cron", now: new Date("2026-11-20T12:00:00Z"), fetcher });
    expect(await syncSimplefin({ trigger: "manual", now: new Date("2026-11-20T12:05:00Z"), fetcher })).toMatchObject({
      status: "skipped",
      reason: expect.stringContaining("10 min"),
    });
    expect(await syncSimplefin({ trigger: "setup", now: new Date("2026-11-20T12:06:00Z"), fetcher })).toMatchObject({ status: "ok" });
    expect(await syncSimplefin({ trigger: "manual", now: new Date("2026-11-20T12:30:00Z"), fetcher })).toMatchObject({ status: "ok" });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("disconnect forgets the stored key but keeps synced data", async () => {
    vi.stubEnv("SIMPLEFIN_ACCESS_URL", "");
    await storeAccessUrl("https://user:secret@bridge.simplefin.org/simplefin");
    await syncSimplefin({ trigger: "setup", now: new Date("2026-11-20T12:00:00Z"), fetcher: async () => bankData([{ id: "T1", date: "2026-11-01", amount: "-5", desc: "X" }]) });

    const before = await syncStatus();
    expect(before.connection).toMatchObject({ connected: true, via: "setup" });
    expect(before.simplefinAccounts).toBe(1);
    expect(JSON.stringify(before)).not.toContain("secret");

    expect(await disconnectSimplefin()).toMatchObject({ connected: false });
    expect(await getAccessUrl()).toBeNull();
    expect(await syncSimplefinNow()).toMatchObject({ status: "skipped", reason: "SimpleFIN is not connected" });
    expect((await db.select().from(financeTransactions)).length).toBe(1);
  });

  it("an env access URL wins and is reported as set on the server", async () => {
    const s = await syncStatus();
    expect(s.connection).toMatchObject({ connected: true, via: "env" });
    expect(JSON.stringify(s)).not.toContain("u:p@");
  });
});
