import { after, NextResponse } from "next/server";
import { isValidCronRequest } from "@/core/net/cron";
import { noteCronCall } from "@/core/net/cron-seen";
import { runDealChecks } from "@/modules/trips/api";
import { inSendingHours } from "@/notify/plan";
import { runNotifications } from "@/notify/run";
import { householdTimeZone, zonedParts } from "@/core/time/zoned";

/**
 * Called hourly by Railway cron. Between 8 AM and 9 PM household time,
 * sends phone notifications for upkeep, registrations and inspections,
 * return deadlines, trip price drops and new things to review, each once
 * per stage. Fares for plans and the prices trips still need are looked up after the response is sent
 * (each can take a minute), so a drop is announced by the next hour's call.
 */
export async function POST(req: Request) {
  if (!isValidCronRequest(req)) return new NextResponse(null, { status: 401 });
  await noteCronCall("notifications");
  const now = new Date();
  if (inSendingHours(zonedParts(now, householdTimeZone()).hour)) {
    after(async () => {
      try {
        const r = await runDealChecks(now);
        if (r.status === "ok" && (r.checked + r.failed > 0 || r.fares !== "none")) console.log(`[cron] trip prices: ${r.checked} checked, ${r.failed} failed, fares ${r.fares}`);
      } catch (err) {
        console.error(`[cron] trip prices failed: ${err instanceof Error ? err.message : err}`);
      }
    });
  }
  try {
    return NextResponse.json(await runNotifications());
  } catch (err) {
    console.error(`[cron] notifications failed: ${err instanceof Error ? err.message : err}`);
    return NextResponse.json({ status: "error" }, { status: 502 });
  }
}
