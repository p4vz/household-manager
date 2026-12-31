import { DISTANCES, PACES, PRIORITIES, SPLITS, monthName, monthsAhead, type PlanBrief } from "../api";
import { Field, inputCls, textareaCls } from "./form";
import { DISTANCE_LABELS, PACE_LABELS, PRIORITY_LABELS, SPLIT_LABELS } from "./format";

/** What each field starts with, as text, by field name. */
export type DialValues = Record<string, string | string[] | undefined>;

export function dialValues(b: PlanBrief): DialValues {
  const t = (v: string | number | null) => (v == null ? undefined : String(v));
  return {
    idea: b.idea,
    tripType: b.tripType,
    months: b.when.mode === "months" ? b.when.months : [],
    around: b.when.mode === "around" ? t(b.when.around) : undefined,
    plusMinus: t(b.when.plusMinus),
    days: t(b.when.days),
    daysPlusMinus: t(b.when.daysPlusMinus),
    whenNote: t(b.when.note),
    flyFrom: b.flyFrom,
    distance: b.distance,
    priority: b.priority,
    bases: t(b.bases),
    nonstop: b.nonstop ? "only" : "prefer",
    budget: t(b.budget),
    maxFare: t(b.maxFare ?? null),
    pace: b.pace,
    split: b.split,
    maxTravelHours: t(b.maxTravelHours),
    stays: t(b.stays),
    mustDos: t(b.mustDos),
    avoid: t(b.avoid),
  };
}

/** What each dial is called, for feedback that offers to fill one in. */
export const DIAL_NAMES: Record<string, string> = {
  idea: "Where or what kind",
  months: "Months",
  around: "Leave around",
  plusMinus: "Give or take, leaving",
  days: "Days away",
  daysPlusMinus: "Give or take, length",
  whenNote: "About timing",
  budget: "Budget",
  maxFare: "Most for flights",
  priority: "What matters most",
  tripType: "Kind of trip",
  distance: "How far",
  nonstop: "Layovers",
  maxTravelHours: "Longest travel day",
  bases: "Places to sleep",
  pace: "Pace",
  split: "Splitting up",
  stays: "Where you like to stay",
  mustDos: "Must do",
  avoid: "Avoid",
};

/** Every dial of a trip request. All optional: anything left alone stays open. */
export function PlanDials({ start, today, open = false }: { start: DialValues; today: string; open?: boolean }) {
  const was = (k: string) => (typeof start[k] === "string" ? start[k] : undefined);
  const months = [start.months ?? []].flat();
  const pick = (name: string, label: string, options: readonly (readonly [string, string])[], fallback: string) => (
    <Field label={label}>
      <select name={name} defaultValue={was(name) ?? fallback} className={inputCls}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </Field>
  );
  const labelled = <K extends string>(keys: readonly K[], labels: Record<K, string>) => keys.map((k) => [k, labels[k]] as const);
  return (
    <div className="space-y-6">
      <Field label="Where, or what kind of trip? Leave it empty to be surprised.">
        <textarea name="idea" maxLength={1500} defaultValue={was("idea")} className={textareaCls} placeholder="Mountains and a lake, by train. Or: somewhere warm with a pool" />
      </Field>
      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">When?</legend>
        <div className="flex flex-wrap gap-2">
          {monthsAhead(today).map((m) => (
            <label key={m} className="flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-sm has-checked:border-primary has-checked:bg-primary/10">
              <input type="checkbox" name="months" value={m} defaultChecked={months.includes(m)} /> {monthName(m).replace(/^(\w{3})\w*/, "$1")}
            </label>
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Or leave around"><input name="around" type="date" min={today} defaultValue={was("around")} className={inputCls} /></Field>
          <Field label="give or take (days)"><input name="plusMinus" type="number" min="0" max="60" defaultValue={was("plusMinus") ?? 3} className={`${inputCls} w-20`} /></Field>
        </div>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">About how long?</legend>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Days away"><input name="days" type="number" min="1" max="45" defaultValue={was("days")} placeholder="Open" className={`${inputCls} w-20`} /></Field>
          <Field label="give or take (days)"><input name="daysPlusMinus" type="number" min="0" max="14" defaultValue={was("daysPlusMinus") ?? 2} className={`${inputCls} w-20`} /></Field>
        </div>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">What can it cost?</legend>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Everything, up to ($)"><input name="budget" type="number" min="0" step="1" defaultValue={was("budget")} className={`${inputCls} w-32`} /></Field>
          <Field label="All the flights, up to ($)"><input name="maxFare" type="number" min="1" step="1" defaultValue={was("maxFare")} placeholder="Any good deal" className={`${inputCls} w-36`} /></Field>
        </div>
        <p className="text-xs text-muted-foreground">The app looks for flights by itself and tells you when they get this cheap.</p>
      </fieldset>
      <details open={open} className="space-y-4">
        <summary className="cursor-pointer text-sm font-medium">More dials</summary>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          {pick("priority", "What matters most", labelled(PRIORITIES, PRIORITY_LABELS), "balance")}
          {pick("tripType", "Kind of trip", [["either", "Either"], ["explore", "Explore several places"], ["resort", "One resort"]], "either")}
          {pick("distance", "How far", labelled(DISTANCES, DISTANCE_LABELS), "any")}
          {pick("nonstop", "Layovers", [["prefer", "Only if unavoidable"], ["only", "Never, nonstop only"]], "prefer")}
          <Field label="Longest travel day (hours)"><input name="maxTravelHours" type="number" min="1" max="40" defaultValue={was("maxTravelHours")} placeholder="Open" className={`${inputCls} w-28`} /></Field>
          <Field label="Fly from"><input name="flyFrom" defaultValue={was("flyFrom") ?? "PHL, EWR, JFK"} maxLength={80} className={`${inputCls} w-36`} /></Field>
          <Field label="Places to sleep"><input name="bases" type="number" min="1" max="10" defaultValue={was("bases")} placeholder="Open" className={`${inputCls} w-24`} /></Field>
          {pick("pace", "Pace", labelled(PACES, PACE_LABELS), "balanced")}
          {pick("split", "Splitting into two groups", labelled(SPLITS, SPLIT_LABELS), "sometimes")}
        </div>
        <Field label="Anything about timing"><input name="whenNote" maxLength={200} defaultValue={was("whenNote")} className={inputCls} placeholder="After school ends, not over July 4" /></Field>
        <Field label="Where you like to stay"><input name="stays" maxLength={1000} defaultValue={was("stays")} className={inputCls} placeholder="Family rooms, a kitchen, a pool" /></Field>
        <Field label="Must do"><input name="mustDos" maxLength={1000} defaultValue={was("mustDos")} className={inputCls} placeholder="A mountain railway, a lake swim" /></Field>
        <Field label="Avoid"><input name="avoid" maxLength={1000} defaultValue={was("avoid")} className={inputCls} placeholder="Early starts, long drives" /></Field>
      </details>
    </div>
  );
}
