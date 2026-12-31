import Link from "next/link";
import { openCount } from "@/modules/family/ui/shopping-board";

/** Shopping lists on the home page: what is left to buy, one tap from the lists. */
export function ShoppingCard({ lists }: { lists: { name: string; sections: { items: { checked: boolean }[] }[] }[] | null }) {
  const left = (lists ?? []).map((l) => ({ name: l.name, n: l.sections.reduce((n, s) => n + openCount(s), 0) })).filter((l) => l.n > 0);
  const total = left.reduce((n, l) => n + l.n, 0);
  return (
    <Link href="/shopping" className="flex items-center gap-3 rounded-xl border p-4 hover:bg-foreground/5 sm:max-w-sm">
      <span className="text-2xl" aria-hidden>
        🛒
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">Shopping</span>
        <span className="block truncate text-sm text-muted-foreground">
          {lists === null ? "Open the lists" : total === 0 ? "Nothing left to buy" : left.map((l) => `${l.name} (${l.n})`).join(" · ")}
        </span>
      </span>
      {total > 0 ? <span className="rounded-full bg-foreground px-2.5 py-0.5 text-sm font-medium tabular-nums text-background">{total}</span> : null}
    </Link>
  );
}
