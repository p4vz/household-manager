import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { requireUserOrRedirect } from "@/core/auth/guard";
import { householdTimeZone } from "@/core/time/zoned";
import { formatMoney } from "@/lib/utils";
import { doubleChargeDetail, viewerFromLabel, visibleAccountLast4, type ChargeDetail } from "@/modules/finance/api";
import { DoubleChargeButtons } from "@/modules/finance/ui/double-charges";
import { doubleChargeAction } from "../../actions";

const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" });

function Charge({ title, charge, last4 }: { title: string; charge: ChargeDetail; last4?: string }) {
  const facts: [string, React.ReactNode][] = [
    ["Date", longDate(charge.date)],
    ["Account", <>{charge.account}{last4 ? <span className="ml-1 font-mono text-xs text-muted-foreground">··{last4}</span> : null}</>],
    ["Bank's wording", charge.bankText],
    ["Bank's memo", charge.memo],
    ["Category", [charge.category, charge.subcategory].filter(Boolean).join(" / ") || "Uncategorized"],
    ["Notes", charge.notes],
    ["Status", charge.pending ? "Pending, not final yet" : "Posted"],
    ["Added", `${charge.addedAt.toLocaleString("en-US", { timeZone: householdTimeZone(), dateStyle: "medium", timeStyle: "short" })}, ${charge.source === "csv" ? "from a CSV file" : "from the bank sync"}`],
  ];
  return (
    <div className="min-w-0 space-y-3 rounded-xl border p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-semibold">{title}</h2>
        <span className="tabular-nums">{formatMoney(charge.amount, { cents: true })}</span>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        {facts.filter(([, value]) => value).map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** The two transactions behind a possible double charge, side by side. */
export default async function DoubleChargePage({ params }: { params: Promise<{ id: string }> }) {
  const viewer = viewerFromLabel((await requireUserOrRedirect()).owner);
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const [detail, last4] = await Promise.all([doubleChargeDetail(viewer, id), visibleAccountLast4(viewer)]);
  if (!detail) notFound();
  const [first, second] = detail.charges;
  return (
    <section className="space-y-4">
      <Link href="/finance#double-charges" className="text-sm underline">Back to Finance</Link>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="text-2xl font-semibold">{second.merchant}: {formatMoney(Math.abs(second.amount), { cents: true })} twice</h1>
        <DoubleChargeButtons id={detail.id} status={detail.status} action={doubleChargeAction} />
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <Charge title="First charge" charge={first} last4={last4[first.accountId]} />
        <Charge title="Second charge" charge={second} last4={last4[second.accountId]} />
      </div>
      <p className="text-sm text-muted-foreground">
        {detail.sameBankText
          ? "The bank described both charges in exactly the same words."
          : "The bank described the two charges differently. Long numbers, such as order or card numbers, are left out here."}
      </p>
      <div className="space-y-2">
        <div className="flex flex-wrap items-baseline gap-x-4">
          <h2 className="font-semibold">Other transactions at {second.merchant}</h2>
          <Link href={`/finance/transactions?q=${encodeURIComponent(second.merchant)}`} className="text-sm underline">See them in Transactions</Link>
        </div>
        {detail.others.length ? (
          <ul className="divide-y rounded-xl border text-sm">
            {detail.others.map((t) => (
              <li key={t.id} className="flex items-baseline gap-3 px-4 py-2">
                <span className="shrink-0 tabular-nums text-muted-foreground">{t.date}</span>
                <span className="min-w-0 flex-1 truncate">{t.account}</span>
                <span className={`shrink-0 tabular-nums ${t.amount < 0 ? "" : "text-success"}`}>{formatMoney(t.amount, { cents: true })}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">None. These two are the only ones here.</p>
        )}
      </div>
    </section>
  );
}
