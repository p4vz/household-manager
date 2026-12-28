import Link from "next/link";
import type { DoubleCharge } from "../review/double-charges";

const money = (n: number) => Math.abs(n).toLocaleString("en-US", { style: "currency", currency: "USD" });

/** The answers for one pair: both real, being disputed, or sorted out with the bank. */
export function DoubleChargeButtons({ id, status, action, className = "" }: {
  id: string;
  status: DoubleCharge["status"];
  action: (form: FormData) => Promise<void>;
  className?: string;
}) {
  const button = "rounded border px-2 py-0.5 text-xs";
  return (
    <form action={action} className={`flex items-center gap-2 ${className}`}>
      <input type="hidden" name="id" value={id} />
      {status === "disputed" ? (
        <>
          <span className="text-xs text-warning">Disputing</span>
          <button name="status" value="fine" className={button}>Sorted</button>
        </>
      ) : (
        <>
          {status === "fine" ? (
            <span className="text-xs text-muted-foreground">Settled</span>
          ) : (
            <button name="status" value="fine" className={button}>Both are real</button>
          )}
          <button name="status" value="disputed" className={button}>Disputing it</button>
        </>
      )}
    </form>
  );
}

/**
 * Possible double charges for a person to check against the bank: the same
 * merchant and amount on one account a day or two apart. Both charges stay
 * in Finance until the bank refunds one.
 */
export function DoubleCharges({ rows, action }: { rows: DoubleCharge[]; action: (form: FormData) => Promise<void> }) {
  if (!rows.length) return null;
  const open = rows.filter((r) => r.status === "open").length;
  return (
    <div id="double-charges" className="space-y-2 rounded-xl border border-warning/40 bg-warning/5 p-4">
      <div>
        <h2 className="font-semibold">Possible double charges{open ? ` (${open})` : ""}</h2>
        <p className="text-xs text-muted-foreground">
          The same amount at the same place, charged twice within two days. Tap one to see both transactions. Check your statement: if it is a mistake, dispute it with the
          bank. Both charges stay here until the bank refunds one.
        </p>
      </div>
      <ul className="divide-y text-sm">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <Link href={`/finance/double-charges/${r.id}`} className="group flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-medium underline decoration-muted-foreground/50 underline-offset-2 group-hover:decoration-current">{r.merchant}</span>
              <span className="tabular-nums">{money(r.amount)} twice</span>
              <span className="text-muted-foreground">
                {r.firstDate === r.secondDate ? r.firstDate : `${r.firstDate} and ${r.secondDate}`} · {r.account}
              </span>
            </Link>
            <DoubleChargeButtons id={r.id} status={r.status} action={action} className="ml-auto" />
          </li>
        ))}
      </ul>
    </div>
  );
}
