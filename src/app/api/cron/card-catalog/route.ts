import { after, NextResponse } from "next/server";
import { isValidCronRequest } from "@/core/net/cron";
import { noteCronCall } from "@/core/net/cron-seen";
import { isCatalogRefreshSlot, runCatalogRefreshIfDue } from "@/modules/finance/api";

/**
 * Called hourly by Railway cron. Once a day (6 AM household time) checks
 * the card catalog entries that are due against their issuers' pages.
 *
 * Each card takes two AI calls with web search, so a run of several cards
 * can take many minutes. That is longer than the cron script's HTTP client
 * waits for a response, which crashed the cron service (2026-11-30). The
 * refresh therefore runs after the response is sent, and reports to the log.
 */
export async function POST(req: Request) {
  if (!isValidCronRequest(req)) return new NextResponse(null, { status: 401 });
  await noteCronCall("card-catalog");
  const now = new Date();
  if (!isCatalogRefreshSlot(now)) return NextResponse.json({ status: "skipped", reason: "Not the refresh slot" });
  after(async () => {
    try {
      const result = await runCatalogRefreshIfDue(now);
      if (result.status === "skipped") {
        console.log(`[cron] card catalog refresh skipped: ${result.reason}`);
        return;
      }
      const counts: Record<string, number> = {};
      for (const r of result.results) counts[r.status] = (counts[r.status] ?? 0) + 1;
      const summary = Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ") || "nothing due";
      console.log(`[cron] card catalog refresh: checked ${result.checked} (${summary})`);
    } catch (err) {
      console.error(`[cron] card catalog refresh failed: ${err instanceof Error ? err.message : err}`);
    }
  });
  return NextResponse.json({ status: "started" }, { status: 202 });
}
