import "server-only";
import { z } from "zod";
import { getApiKey, type KeyTestResult } from "@/core/ai/keys";
import { outboundFetch } from "./outbound";

/**
 * Google Flights and Google Hotels prices through SerpApi (free plan: 250
 * searches a month; failed and repeated searches are free, checked
 * 2026-12-31). The key travels in the query string because that is the only
 * way SerpApi takes it, so URLs from here are never logged.
 */

const Account = z.object({ total_searches_left: z.number() });

/** Searches left this month, or null when it can't be told. Free to ask. */
export async function searchesLeft(key?: string): Promise<{ status: number; left: number | null }> {
  const k = key ?? (await getApiKey("serpapi"));
  if (!k) return { status: 401, left: null };
  try {
    const res = await outboundFetch(`https://serpapi.com/account.json?${new URLSearchParams({ api_key: k })}`, { signal: AbortSignal.timeout(15_000) });
    const body = Account.safeParse(res.ok ? await res.json() : null);
    return { status: res.status, left: body.success ? body.data.total_searches_left : null };
  } catch {
    return { status: 0, left: null };
  }
}

export async function testSerpApiKey(key: string): Promise<KeyTestResult> {
  const { status, left } = await searchesLeft(key);
  if (status === 401 || status === 403) return { ok: false, rejected: true, message: `SerpApi rejected this key (HTTP ${status}).` };
  if (left == null) return { ok: false, message: "Couldn't check the key with SerpApi. Try again in a minute." };
  return { ok: true, message: `Key works. ${left} searches left this month.` };
}

/** One search. `error` is a sentence for the person. */
export async function serpSearch(params: Record<string, string>): Promise<{ body: unknown } | { error: string }> {
  const key = await getApiKey("serpapi");
  if (!key) return { error: "Add a SerpApi key in Settings first." };
  try {
    const res = await outboundFetch(`https://serpapi.com/search.json?${new URLSearchParams({ ...params, api_key: key })}`, { signal: AbortSignal.timeout(60_000) });
    if (res.status === 401 || res.status === 403) return { error: "SerpApi rejected the key. Replace it in Settings." };
    if (res.status === 429) return { error: "This month's free searches are used up." };
    if (!res.ok) return { error: `The price search failed (HTTP ${res.status}).` };
    return { body: await res.json() };
  } catch {
    return { error: "The price search didn't answer in time." };
  }
}
