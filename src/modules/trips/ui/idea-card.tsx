import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatMoney } from "@/lib/utils";
import type { CardPerks, PlanIdea } from "../api";
import { FIT_LABELS, WALKING_LABELS, fitVariant, mapUrl } from "./format";
import { PointsUses } from "./points-uses";

export function IdeaCard({ idea: i, budget, perks, actions }: { idea: PlanIdea; budget: number | null; perks: CardPerks; actions: React.ReactNode }) {
  return (
    <Card className={i.mark === "keep" ? "border-primary" : ""}>
      <CardHeader>
        <CardTitle>{i.title}</CardTitle>
        <CardDescription>{i.where}</CardDescription>
        <div className="flex flex-wrap gap-1">
          {i.surprise ? <Badge>Surprise</Badge> : null}
          <Badge variant={fitVariant(i.fit.level)}>{FIT_LABELS[i.fit.level]}</Badge>
          <Badge variant="outline">{i.vibe}</Badge>
          <Badge variant="outline">{WALKING_LABELS[i.walking]}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p>{i.summary}</p>
        <p>{i.fit.why}</p>
        <ul className="list-disc pl-5">
          {i.highlights.map((h) => <li key={h}><a className="underline decoration-dotted" href={mapUrl(h, i.where)} target="_blank" rel="noreferrer noopener">{h}</a></li>)}
        </ul>
        <p>{i.gettingThere} <span className="text-muted-foreground">About {i.travelHours} h door to door, {i.days} days away.</span></p>
        <p>{i.bestTime}</p>
        <p>
          <strong className="tabular-nums">{formatMoney(i.costLow)} to {formatMoney(i.costHigh)}</strong> <span className="text-muted-foreground">is Claude&apos;s guess, not checked yet.</span>
          {budget != null && i.costLow > budget ? <span className="text-warning"> Over your {formatMoney(budget)}.</span> : null}
        </p>
        <PointsUses uses={i.points} perks={perks} />
        {i.glutenFree ? <p><strong>Gluten-free:</strong> {i.glutenFree}</p> : null}
        <p><strong>The trade-off:</strong> {i.tradeOff}</p>
        {i.source ? <a className="text-xs underline" href={i.source} target="_blank" rel="noreferrer noopener">Read about it</a> : <span className="text-xs text-muted-foreground">No page found for this one. Places are checked one by one when you build routes.</span>}
        {actions}
      </CardContent>
    </Card>
  );
}
