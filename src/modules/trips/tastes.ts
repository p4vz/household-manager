/**
 * What each traveller and the family like, as the AI may hear it: people are
 * "adult 1" or "child, age 7", also inside free text. Pure code.
 */

export type Taste = { who: string; likes: string; dislikes: string };
export type PastTrip = { place: string; when: string; who: string[]; liked: string; disliked: string };
export type TasteNotes = { people: Taste[]; family: Omit<Taste, "who"> | null; pastTrips: PastTrip[] };
export const NO_TASTES: TasteNotes = { people: [], family: null, pastTrips: [] };

type Person = { id: string; name: string; label: string };

/** Numbers the adults, so two of them can be told apart. */
export function labelPeople(list: { id: string; name: string; kind: "adult" | "child"; age: number | null }[]): Person[] {
  let adults = 0;
  let kids = 0;
  return list.map((t) => ({ id: t.id, name: t.name, label: t.kind === "adult" ? `adult ${++adults}` : t.age == null ? `child ${++kids}` : `child, age ${t.age}` }));
}

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Travellers' names in what someone typed become their labels. Longest first, so "Mary Ann" goes before "Mary". */
export function maskNames(text: string, people: Person[]): string {
  const names = people.flatMap((p) => [p.name, ...p.name.split(/\s+/)].filter((n) => n.length > 2).map((n) => ({ n, label: p.label }))).sort((a, b) => b.n.length - a.n.length);
  return names.reduce((t, { n, label }) => t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${literal(n)}(?![\\p{L}\\p{N}])`, "giu"), label), text);
}
