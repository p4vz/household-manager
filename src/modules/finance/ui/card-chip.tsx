/**
 * A card's name with its picture beside it, for places that recommend a
 * card. The picture comes from the encrypted card pictures (already covered:
 * no numbers, codes or last names) and is rendered only in the app; it is
 * never part of anything sent to an AI or an assistant.
 */
export function CardChip({ name, image, strong }: { name: string; image?: string | null; strong?: boolean }) {
  const label = strong ? <strong>{name}</strong> : <span>{name}</span>;
  if (!image) return label;
  return (
    <span className="inline-flex items-center gap-1.5 align-middle">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={image} alt="" className="h-7 w-auto rounded-sm border bg-white object-contain" />
      {label}
    </span>
  );
}

/** Looks a card's picture up by the name the rewards code uses for it. */
export function cardImageLookup(cards: { accountId: string; name: string }[], images: Record<string, string>) {
  const byName = new Map(cards.map((c) => [c.name, images[c.accountId]]));
  return (name: string): string | null => byName.get(name) ?? null;
}

type NamedCard = { displayName: string | null; officialNameShown: string; image: string | null; kind: string };

/**
 * Cards (with pictures) named in a piece of text, such as an Ask Claude
 * answer that recommends one. Matching happens in the app after the answer
 * arrives; the pictures are never given to the AI.
 */
export function cardsNamedIn(text: string, accounts: NamedCard[]): { name: string; image: string }[] {
  const lower = text.toLowerCase();
  const out: { name: string; image: string }[] = [];
  for (const a of accounts) {
    if (!a.image || (a.kind !== "credit" && a.kind !== "business_credit")) continue;
    const names = [a.displayName, a.officialNameShown].filter((n): n is string => Boolean(n && n.trim().length >= 4));
    const hit = names.find((n) => lower.includes(n.toLowerCase()));
    if (hit && !out.some((o) => o.image === a.image)) out.push({ name: a.displayName ?? a.officialNameShown, image: a.image });
  }
  return out;
}
