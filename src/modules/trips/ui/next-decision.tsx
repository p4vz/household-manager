import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { Decision } from "../api";
import { formatDay } from "./format";

/** The single next thing to settle, so finishing a trip never means facing the whole list. */
export function NextDecision({ decision: { next, booked, total }, slug }: { decision: { next: Decision | null; booked: number; total: number }; slug: string }) {
  if (!total) return null;
  return (
    <Card className="border-primary">
      <CardHeader>
        <CardTitle>{next ? `Next: ${next.title}` : "Everything is booked"}</CardTitle>
        <CardDescription>{booked} of {total} booked</CardDescription>
      </CardHeader>
      {next ? (
        <CardContent className="space-y-2 text-sm">
          <p>{next.why}{next.opensOn ? ` Booking opens ${formatDay(next.opensOn)}.` : ""}</p>
          <Link className="font-medium underline" href={`/trips/${slug}/book#book-${next.id}`}>Do this one now</Link>
        </CardContent>
      ) : null}
    </Card>
  );
}
