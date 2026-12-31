import { SubmitButton } from "@/components/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { householdTimeZone, zonedParts } from "@/core/time/zoned";
import { OWNER_LABELS } from "@/modules/finance/api";
import { PROGRAMS, PROGRAM_IDS, isOldBalance, listPointsBalances } from "@/modules/trips/api";
import { ErrorBanner, Field, inputCls } from "@/modules/trips/ui/form";
import { formatDay } from "@/modules/trips/ui/format";
import { savePointsBalanceAction } from "../actions";

const HOLDERS = ["user1", "user2"] as const;

export default async function PointsPage({ searchParams }: PageProps<"/trips/points">) {
  const { error } = await searchParams;
  const balances = await listPointsBalances();
  const today = zonedParts(new Date(), householdTimeZone()).date;
  const total = (p: string) => balances.filter((b) => b.program === p).reduce((s, b) => s + b.balance, 0);

  return (
    <section className="max-w-4xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Points and miles</h1>
        <p className="text-sm text-muted-foreground">
          The bank connection doesn&apos;t include points, so type the balances here. You both see them. Don&apos;t enter member numbers.
        </p>
      </div>
      <ErrorBanner error={error} />
      <Card>
        <CardHeader><CardTitle>Balances</CardTitle></CardHeader>
        <CardContent>
          {balances.length ? (
            <ul className="divide-y text-sm">
              {PROGRAM_IDS.filter((p) => balances.some((b) => b.program === p)).map((p) => (
                <li key={p} className="py-2">
                  <div className="flex justify-between font-medium"><span>{PROGRAMS[p].label}</span><span className="tabular-nums">{total(p).toLocaleString("en-US")}</span></div>
                  {balances.filter((b) => b.program === p).map((b) => (
                    <div key={b.id} className="flex justify-between text-muted-foreground">
                      <span>{OWNER_LABELS[b.holder]}, {formatDay(b.asOf)}{isOldBalance(b.asOf, today) ? " (worth updating)" : ""}</span>
                      <span className="tabular-nums">{b.balance.toLocaleString("en-US")}</span>
                    </div>
                  ))}
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted-foreground">Nothing entered yet.</p>}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>Add or update a balance</CardTitle></CardHeader>
        <CardContent>
          <form action={savePointsBalanceAction} className="flex flex-wrap items-end gap-3">
            <Field label="Program">
              <select name="program" className={inputCls}>{PROGRAM_IDS.map((p) => <option key={p} value={p}>{PROGRAMS[p].label}</option>)}</select>
            </Field>
            <Field label="Whose">
              <select name="holder" className={inputCls}>{HOLDERS.map((h) => <option key={h} value={h}>{OWNER_LABELS[h]}</option>)}</select>
            </Field>
            <Field label="Points (empty to remove)"><input name="balance" inputMode="numeric" pattern="[0-9,\s]*" className={`${inputCls} w-36`} placeholder="120,000" /></Field>
            <SubmitButton pending="Saving…" className={buttonVariants({ size: "sm" })}>Save</SubmitButton>
          </form>
        </CardContent>
      </Card>
    </section>
  );
}
