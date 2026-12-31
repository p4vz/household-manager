import type { CardPerks, PointsUse } from "../api";

const WHAT = { flight: "✈️", stay: "🏨", activity: "🎯" } as const;

/** What could be paid with points, and which held card's points reach it. For information: the app never spends any. */
export function PointsUses({ uses, perks }: { uses: PointsUse[]; perks: CardPerks }) {
  if (!uses.length) return null;
  return (
    <div>
      <h3 className="font-medium">Can be paid with points</h3>
      <ul className="space-y-1">
        {uses.map((u, i) => {
          const program = perks.programs.find((p) => p.label === u.program);
          const cards = [...new Set(program?.from.flatMap((f) => f.cards) ?? [])];
          return (
            <li key={i}>
              {WHAT[u.on]} {u.what}: {u.program}{cards.length ? `, with ${cards.join(" or ")}` : ""}
              <div className="text-muted-foreground">{u.how}</div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
