import Link from "next/link";
import { SubmitButton } from "@/components/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PACES, SPLITS, aiConfigured, listTravelers } from "@/modules/trips/api";
import { ErrorBanner, Field, inputCls, textareaCls } from "@/modules/trips/ui/form";
import { PACE_LABELS, SPLIT_LABELS } from "@/modules/trips/ui/format";
import { startPlanAction } from "../actions";

export default async function PlanTripPage({ searchParams }: PageProps<"/trips/plan">) {
  const { error, ...typed } = await searchParams;
  const was = (k: string) => (typeof typed[k] === "string" ? typed[k] : undefined);
  const [travelers, ai] = await Promise.all([listTravelers(), aiConfigured()]);

  return (
    <section className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Plan a new trip</h1>
        <p className="text-sm text-muted-foreground">Answer the first three. The rest is optional.</p>
      </div>
      <ErrorBanner error={error} />
      {!ai ? (
        <p className="text-sm">
          Planning needs Claude. <Link className="underline" href="/settings">Connect it in Settings</Link> first.
        </p>
      ) : null}
      <Card>
        <CardContent>
          <form action={startPlanAction} className="space-y-6">
            <Field label="Where, or what kind of trip?">
              <textarea name="idea" required minLength={3} maxLength={1500} defaultValue={was("idea")} className={textareaCls} placeholder="A week in Switzerland by train, with mountains and a lake" />
            </Field>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">When, and for how long?</legend>
              <div className="flex flex-wrap items-end gap-3">
                <Field label="Leave no earlier than"><input name="earliest" type="date" required defaultValue={was("earliest")} className={inputCls} /></Field>
                <Field label="Home by"><input name="latest" type="date" required defaultValue={was("latest")} className={inputCls} /></Field>
                <Field label="Nights away"><input name="nights" type="number" min="1" max="30" required defaultValue={was("nights") ?? 7} className={`${inputCls} w-20`} /></Field>
              </div>
            </fieldset>

            <details className="space-y-4">
              <summary className="cursor-pointer text-sm font-medium">More detail</summary>
              <div className="mt-4 flex flex-wrap items-end gap-3">
                <Field label="Kind of trip">
                  <select name="tripType" defaultValue="either" className={inputCls}>
                    <option value="either">Either</option>
                    <option value="explore">Explore several places</option>
                    <option value="resort">One resort</option>
                  </select>
                </Field>
                <Field label="Pace">
                  <select name="pace" defaultValue="balanced" className={inputCls}>
                    {PACES.map((p) => <option key={p} value={p}>{PACE_LABELS[p]}</option>)}
                  </select>
                </Field>
                <Field label="Splitting into two groups">
                  <select name="split" defaultValue="sometimes" className={inputCls}>
                    {SPLITS.map((s) => <option key={s} value={s}>{SPLIT_LABELS[s]}</option>)}
                  </select>
                </Field>
                <Field label="Budget for everything ($)"><input name="budget" type="number" min="0" step="1" className={`${inputCls} w-28`} /></Field>
                <Field label="Longest travel day (hours)"><input name="maxTravelHours" type="number" min="1" max="30" className={`${inputCls} w-24`} /></Field>
                <Field label="Fly from"><input name="flyFrom" defaultValue="PHL, EWR, JFK" maxLength={80} className={`${inputCls} w-36`} /></Field>
              </div>
              {travelers.length ? (
                <fieldset className="space-y-2">
                  <legend className="text-xs text-muted-foreground">Who is going</legend>
                  <div className="flex flex-wrap gap-4 text-sm">
                    {travelers.map((t) => (
                      <label key={t.id} className="flex items-center gap-2"><input type="checkbox" name="travelerIds" value={t.id} defaultChecked /> {t.name}</label>
                    ))}
                  </div>
                </fieldset>
              ) : null}
              <Field label="Where you like to stay"><input name="stays" maxLength={1000} className={inputCls} placeholder="Family rooms, a kitchen, a pool" /></Field>
              <Field label="Must do"><input name="mustDos" maxLength={1000} className={inputCls} placeholder="A mountain railway, a lake swim" /></Field>
              <Field label="Avoid"><input name="avoid" maxLength={1000} className={inputCls} placeholder="Early starts, long drives" /></Field>
            </details>

            {travelers.length === 0 ? (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Who is going?</legend>
                <div className="flex flex-wrap items-end gap-3">
                  <Field label="Adults"><input name="adults" type="number" min="0" max="8" defaultValue={2} className={`${inputCls} w-20`} /></Field>
                  <Field label="Children's ages"><input name="childAges" className={`${inputCls} w-32`} placeholder="7, 3" /></Field>
                </div>
                <p className="text-xs text-muted-foreground">
                  Add everyone under <Link className="underline" href="/trips/travelers">Travellers</Link> once and this is filled in. Until then, plans assume someone has coeliac disease.
                </p>
              </fieldset>
            ) : null}

            <SubmitButton pending="Starting…" className={buttonVariants()}>Find routes</SubmitButton>
            <p className="text-xs text-muted-foreground">Claude gets your wishes, dates, airports and the children&apos;s ages. Names, cards, documents and balances are not sent.</p>
          </form>
        </CardContent>
      </Card>
    </section>
  );
}
