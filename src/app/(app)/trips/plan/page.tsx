import Link from "next/link";
import { SubmitButton } from "@/components/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { householdTimeZone, zonedParts } from "@/core/time/zoned";
import { aiConfigured, listTravelers } from "@/modules/trips/api";
import { ErrorBanner, Field, inputCls } from "@/modules/trips/ui/form";
import { FormFeedback } from "@/modules/trips/ui/feedback";
import { DIAL_NAMES, PlanDials } from "@/modules/trips/ui/plan-dials";
import { feedbackAction, startPlanAction } from "../actions";

export default async function PlanTripPage({ searchParams }: PageProps<"/trips/plan">) {
  const { error, ...typed } = await searchParams;
  const [travelers, ai] = await Promise.all([listTravelers(), aiConfigured()]);
  const was = (k: string) => (typeof typed[k] === "string" ? typed[k] : undefined);

  return (
    <section className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Plan a new trip</h1>
        <p className="text-sm text-muted-foreground">Everything is optional. You get about six ideas first, then narrow them down together, while the app looks for cheap flights. It starts from your <Link className="underline" href="/trips/tastes">tastes and earlier trips</Link>.</p>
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
            <PlanDials start={{ budget: "15000", ...typed }} today={zonedParts(new Date(), householdTimeZone()).date} />
            {travelers.length ? (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Who is going?</legend>
                <div className="flex flex-wrap gap-4 text-sm">
                  {travelers.map((t) => (
                    <label key={t.id} className="flex items-center gap-2"><input type="checkbox" name="travelerIds" value={t.id} defaultChecked /> {t.name}</label>
                  ))}
                </div>
              </fieldset>
            ) : (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Who is going?</legend>
                <div className="flex flex-wrap items-end gap-3">
                  <Field label="Adults"><input name="adults" type="number" min="0" max="8" defaultValue={was("adults") ?? 2} className={`${inputCls} w-20`} /></Field>
                  <Field label="Children's ages"><input name="childAges" defaultValue={was("childAges") ?? "7, 3"} className={`${inputCls} w-32`} /></Field>
                </div>
                <p className="text-xs text-muted-foreground">
                  Add everyone under <Link className="underline" href="/trips/travelers">Travellers</Link> once and this is filled in. Until then, plans assume someone has coeliac disease.
                </p>
              </fieldset>
            )}
            {ai ? <FormFeedback ask={feedbackAction} about="trip" label="Get feedback first" names={DIAL_NAMES} /> : null}
            <SubmitButton pending="Starting…" className={buttonVariants()}>Find ideas</SubmitButton>
            <p className="text-xs text-muted-foreground">Claude and Gemini get your wishes, tastes, earlier trips, dates, airports, the travellers&apos; ages, and the names of the points programs and lounges your cards reach. Names, card numbers, documents and balances are not sent.</p>
          </form>
        </CardContent>
      </Card>
    </section>
  );
}
