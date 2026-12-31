import Link from "next/link";
import { SubmitButton } from "@/components/submit-button";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { aiConfigured, tasteBook } from "@/modules/trips/api";
import { FormFeedback } from "@/modules/trips/ui/feedback";
import { ErrorBanner, Field, inputCls, textareaCls } from "@/modules/trips/ui/form";
import { formatDateRange } from "@/modules/trips/ui/format";
import { addPastTripAction, deletePastTripAction, feedbackAction, saveTastesAction } from "../actions";

const NAMES = { likes: "Enjoys", dislikes: "Would rather skip" };

export default async function TastesPage({ searchParams }: PageProps<"/trips/tastes">) {
  const { error } = await searchParams;
  const [{ travelers, family, past, toReview }, ai] = await Promise.all([tasteBook(), aiConfigured()]);
  const name = new Map(travelers.map((t) => [t.id, t.name]));
  const save = buttonVariants({ size: "sm" });
  const tastes = (who: string, title: string, about: string, start: { likes: string | null; dislikes: string | null } | null, hints: [string, string]) => (
    <Card key={who}>
      <CardHeader><CardTitle>{title}</CardTitle><CardDescription>{about}</CardDescription></CardHeader>
      <CardContent>
        <form action={saveTastesAction} className="space-y-3">
          <input type="hidden" name="who" value={who} />
          <Field label={NAMES.likes}><textarea name="likes" maxLength={1500} defaultValue={start?.likes ?? ""} placeholder={hints[0]} className={`${textareaCls} w-full`} /></Field>
          <Field label={NAMES.dislikes}><textarea name="dislikes" maxLength={1500} defaultValue={start?.dislikes ?? ""} placeholder={hints[1]} className={`${textareaCls} w-full`} /></Field>
          {ai ? <FormFeedback ask={feedbackAction} about="tastes" label="What does this tell you?" names={NAMES} /> : null}
          <SubmitButton pending="Saving…" className={save}>Save</SubmitButton>
        </form>
      </CardContent>
    </Card>
  );
  const pastForm = (trip: { id: string; name: string; when: string } | null) => (
    <form action={addPastTripAction} className="space-y-3">
      {trip ? (
        <><input type="hidden" name="tripId" value={trip.id} /><input type="hidden" name="place" value={trip.name} /><input type="hidden" name="whenText" value={trip.when} /></>
      ) : (
        <div className="flex flex-wrap gap-3">
          <Field label="Where"><input name="place" required maxLength={120} placeholder="Aruba, all-inclusive" className={`${inputCls} w-56`} /></Field>
          <Field label="About when"><input name="whenText" maxLength={60} placeholder="Spring 2025" className={`${inputCls} w-36`} /></Field>
        </div>
      )}
      {travelers.length ? (
        <fieldset className="flex flex-wrap gap-4 text-sm">
          <legend className="text-xs text-muted-foreground">Who went</legend>
          {travelers.map((t) => <label key={t.id} className="flex items-center gap-2"><input type="checkbox" name="travelerIds" value={t.id} defaultChecked /> {t.name}</label>)}
        </fieldset>
      ) : null}
      <Field label="What worked"><textarea name="liked" maxLength={1500} placeholder="The kids' pool, walking to dinner" className={`${textareaCls} w-full`} /></Field>
      <Field label="What didn't"><textarea name="disliked" maxLength={1500} placeholder="Two layovers with a tired three-year-old" className={`${textareaCls} w-full`} /></Field>
      <SubmitButton pending="Saving…" className={save}>Save</SubmitButton>
    </form>
  );
  return (
    <section className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Tastes</h1>
        <p className="text-sm text-muted-foreground">Every plan starts from this. A solo trip uses only that person&apos;s tastes, a family trip uses everyone&apos;s. Names are taken out before AI sees it.</p>
      </div>
      <ErrorBanner error={error} />
      {travelers.length ? null : <p className="text-sm">Add each person under <Link className="underline" href="/trips/travelers">Travellers</Link> first, and they get their own box here.</p>}
      {travelers.map((t) =>
        tastes(t.id, t.name, t.kind === "adult" ? "On any trip, with or without the family." : "What makes a good day for them. It changes fast, so update it now and then.", t, t.kind === "adult" ? ["Hiking, old towns, good coffee, a morning alone", "Crowds, long bus tours"] : ["Trains, swimming, playgrounds, animals", "Long museums, late dinners"]),
      )}
      {tastes("family", "All together", "What you enjoy as a family.", family, ["Exploring a new town, a pool in the afternoon", "Changing hotels every night, red-eye flights"])}
      <Card id="past">
        <CardHeader><CardTitle>Trips you&apos;ve taken</CardTitle><CardDescription>What worked and what didn&apos;t says more than any wish list.</CardDescription></CardHeader>
        <CardContent className="space-y-6 text-sm">
          {past.length ? (
            <ul className="divide-y">
              {past.map((p) => (
                <li key={p.id} className="flex items-start justify-between gap-3 py-3">
                  <div>
                    <p className="font-medium">{p.place}{p.whenText ? <span className="font-normal text-muted-foreground">, {p.whenText}</span> : null}</p>
                    {p.travelerIds.length ? <p className="text-muted-foreground">{p.travelerIds.flatMap((id) => name.get(id) ?? []).join(", ")}</p> : null}
                    {p.liked ? <p>Worked: {p.liked}</p> : null}
                    {p.disliked ? <p>Didn&apos;t: {p.disliked}</p> : null}
                  </div>
                  <form action={deletePastTripAction}><input type="hidden" name="id" value={p.id} /><Button size="sm" variant="ghost">Remove</Button></form>
                </li>
              ))}
            </ul>
          ) : null}
          {toReview.map((t) => (
            <details key={t.id} className="rounded-md border p-3">
              <summary className="cursor-pointer font-medium">How was {t.name}?</summary>
              <div className="mt-3">{pastForm({ id: t.id, name: `${t.name} (${t.destination})`.slice(0, 120), when: formatDateRange(t.startDate, t.endDate) })}</div>
            </details>
          ))}
          <div className="space-y-3"><h2 className="font-medium">Add a trip</h2>{pastForm(null)}</div>
        </CardContent>
      </Card>
    </section>
  );
}
