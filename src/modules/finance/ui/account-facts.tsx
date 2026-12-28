import type { AccountFacts, OtherAccount } from "../review/account-facts";
import { CardThumb } from "./card-thumbs";

/** Shared by the server page and the merge picker, so it takes plain data only. */

const day = (iso: string, year = true) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });
const money = (n: number, currency = "USD") => n.toLocaleString("en-US", { style: "currency", currency });

/** One line that tells similar accounts apart, e.g. in a sentence about another account. */
export function accountLine(a: OtherAccount) {
  return `${a.name} (${[a.bank ?? "bank not known", a.last4 ? `ending ${a.last4}` : "last 4 not known", a.owner].join(", ")})`;
}

/** The same for a dropdown choice, with the type and when it was last used. */
export function accountOption(f: AccountFacts) {
  const latest = f.recent[0];
  return [
    f.name,
    f.bank ?? "bank not known",
    f.last4 ? `ending ${f.last4}` : "last 4 not known",
    f.kindLabel,
    f.ownerLabel,
    ...(f.copy ? ["copy of another account"] : []),
    ...(f.active ? [] : ["inactive"]),
    latest ? `last: ${day(latest.date)} ${latest.merchant}` : "no transactions",
  ].join(" · ");
}

/** Bank, last 4, owner, type, balance, latest transactions, and whether the bank reports it twice. */
export function AccountFactsView({ facts: f }: { facts: AccountFacts }) {
  return (
    <div className="flex gap-3 text-xs text-muted-foreground">
      <CardThumb accountId={f.accountId} className="h-9 shrink-0" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm text-foreground">
          {f.bank ?? <Unknown>Bank not known</Unknown>}
          {" · "}
          {f.last4 ? <span className="font-mono">•••• {f.last4}</span> : <Unknown>Last 4 not known</Unknown>}
          {" · "}
          {f.ownerLabel}
          {" · "}
          {f.kindLabel}
          {f.active ? "" : " · Inactive"}
        </p>
        <p>
          {f.linked ? "Bank sync" : "Imported history only"}
          {" · "}
          {f.count && f.first && f.last
            ? `${f.count.toLocaleString("en-US")} ${f.count === 1 ? "transaction" : "transactions"}, ${day(f.first)} to ${day(f.last)}`
            : "No transactions here"}
          {f.balance != null ? ` · Balance ${money(f.balance, f.currency)}` : ""}
        </p>
        {f.recent.length > 0 && (
          <p>
            Latest:{" "}
            {f.recent.map((r, i) => (
              <span key={i}>
                {i > 0 ? ", " : ""}
                {day(r.date, false)} {r.merchant} <span className="tabular-nums">{money(r.amount, f.currency)}</span>
              </span>
            ))}
          </p>
        )}
        {f.copy && (
          <Notice>
            Same card, reported twice by the bank. This one is the copy
            {f.copy.of ? <> of {accountLine(f.copy.of)}</> : null}. Charges on both are counted once, on the main account.
          </Notice>
        )}
        {f.copies.length > 0 && (
          <Notice>
            Same card, reported twice by the bank. This one is the main account; the copy is {f.copies.map(accountLine).join(" and ")}.
          </Notice>
        )}
        {f.sameName.length > 0 && (
          <Notice>
            Same name as {f.sameName.map(accountLine).join(" and ")}, but not known to be the same account. Compare the last 4 and the latest
            transactions.
          </Notice>
        )}
      </div>
    </div>
  );
}

function Unknown({ children }: { children: React.ReactNode }) {
  return <span className="italic text-muted-foreground">{children}</span>;
}

function Notice({ children }: { children: React.ReactNode }) {
  return <p className="rounded-md bg-muted px-2 py-1 text-foreground">{children}</p>;
}
