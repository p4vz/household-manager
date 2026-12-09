import "server-only";
import { outboundFetch } from "@/core/net/outbound";
import { parseLrc, pickLyrics, type LyricLine, type LyricsCandidate } from "./lrc";

/**
 * Song lyrics from LRCLIB (lrclib.net): free, keyless, with time-synced
 * lyrics for many songs. Only the song's title and artist are sent.
 * Answers are cached in memory for a day so "Listen again" on the same song
 * doesn't ask twice.
 */

export type SongLyrics = {
  /** Time-synced lines, when LRCLIB has them. */
  synced: LyricLine[] | null;
  /** Plain text, the fallback when there are no synced lines. */
  plain: string | null;
  instrumental: boolean;
  /** Song length in seconds, when known. */
  duration: number | null;
};

const TTL_MS = 24 * 60 * 60_000;
const cache = new Map<string, { at: number; value: SongLyrics | null }>();

type LrclibTrack = LyricsCandidate & { duration?: number | null };

export async function findLyrics(title: string, artist: string): Promise<SongLyrics | null> {
  const key = `${title}\u0000${artist}`.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const url = new URL("https://lrclib.net/api/search");
  url.searchParams.set("track_name", title);
  url.searchParams.set("artist_name", artist);
  let found: LrclibTrack[];
  try {
    const res = await outboundFetch(url, {
      headers: { "User-Agent": "household-app-lyrics/1.0" },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return null; // not cached: try again next time
    }
    const body: unknown = await res.json();
    found = Array.isArray(body) ? (body as LrclibTrack[]).filter((t) => t && typeof t.trackName === "string" && typeof t.artistName === "string") : [];
  } catch {
    return null;
  }
  const best = pickLyrics(found, title, artist);
  const value: SongLyrics | null = best
    ? {
        synced: best.syncedLyrics?.trim() ? parseLrc(best.syncedLyrics) : null,
        plain: best.plainLyrics?.trim() || null,
        instrumental: Boolean(best.instrumental),
        duration: typeof best.duration === "number" && best.duration > 0 ? best.duration : null,
      }
    : null;
  if (value?.synced && value.synced.length === 0) value.synced = null;
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 500) cache.delete(cache.keys().next().value as string);
  return value;
}
