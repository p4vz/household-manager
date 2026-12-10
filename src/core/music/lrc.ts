/**
 * Pure helpers for the Lyrics tab: LRC parsing, AudD timecodes and finding
 * the line that is playing. No I/O, so they are unit tested.
 */

export type LyricLine = { at: number; text: string };

/**
 * "[01:23.45] words" lines into time-ordered lines (seconds). A line with
 * several stamps ("[00:10][01:10] chorus") appears at each time. Metadata
 * tags ("[ar:...]") and unstamped lines are dropped. Empty text is kept as a
 * pause, so the highlight leaves the last line during an instrumental break.
 */
export function parseLrc(lrc: string): LyricLine[] {
  const out: LyricLine[] = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const stamps: number[] = [];
    let rest = raw.trim();
    for (;;) {
      const m = /^\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/.exec(rest);
      if (!m) break;
      const frac = m[3] ? Number(m[3]) / 10 ** m[3].length : 0;
      stamps.push(Number(m[1]) * 60 + Number(m[2]) + frac);
      rest = rest.slice(m[0].length);
    }
    const text = rest.trim();
    for (const at of stamps) out.push({ at, text });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** AudD's "02:32" or "1:02:32" into seconds; null when it isn't a timecode. */
export function parseTimecode(tc: unknown): number | null {
  if (typeof tc !== "string" || !/^\d{1,2}(:\d{1,2}){1,2}$/.test(tc.trim())) return null;
  return tc
    .trim()
    .split(":")
    .reduce((s, part) => s * 60 + Number(part), 0);
}

/** Index of the line playing at `position` seconds, or -1 before the first line. */
export function currentLineIndex(lines: LyricLine[], position: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].at <= position) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** Lower-cased words, for comparing a recognized title with a lyrics entry. */
function words(s: string): string[] {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .replace(/\b(feat|ft|featuring)\b.*$/, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function overlap(a: string, b: string): number {
  const wa = words(a);
  const wb = new Set(words(b));
  if (wa.length === 0 || wb.size === 0) return 0;
  return wa.filter((w) => wb.has(w)).length / Math.max(wa.length, wb.size);
}

export type LyricsCandidate = {
  trackName: string;
  artistName: string;
  duration?: number | null;
  instrumental?: boolean;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
};

/**
 * Picks the best lyrics entry for a recognized song: title and artist must
 * roughly match; synced lyrics beat plain ones; then the closer match wins.
 */
export function pickLyrics<T extends LyricsCandidate>(found: T[], title: string, artist: string): T | null {
  let best: { c: T; score: number } | null = null;
  for (const c of found) {
    const t = overlap(title, c.trackName);
    const a = Math.max(overlap(artist, c.artistName), overlap(c.artistName, artist));
    if (t < 0.5 || a < 0.3) continue;
    const hasWords = Boolean(c.syncedLyrics?.trim() || c.plainLyrics?.trim());
    if (!hasWords && !c.instrumental) continue;
    const score = t * 2 + a + (c.syncedLyrics?.trim() ? 2 : 0) + (hasWords ? 1 : 0);
    if (!best || score > best.score) best = { c, score };
  }
  return best?.c ?? null;
}

/**
 * Where a clip sits in the song, from a few words heard in it: the synced
 * line that shares the most words with them (at least two, and over half of
 * the heard ones). Returns that line's time, or null when nothing fits.
 */
export function lineMatchingHeard(lines: LyricLine[], heard: string): number | null {
  const h = words(heard);
  if (h.length < 2) return null;
  let best: { at: number; score: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    // A line and the next together, since a clip often spans a line break.
    // Ties go to the line that holds more of the words itself, so the clip isn't placed a line early.
    const pair = new Set(words(`${lines[i].text} ${lines[i + 1]?.text ?? ""}`));
    const own = new Set(words(lines[i].text));
    const hits = h.filter((w) => pair.has(w)).length;
    const score = hits * 100 + h.filter((w) => own.has(w)).length;
    if (hits >= 2 && hits / h.length > 0.5 && (!best || score > best.score)) best = { at: lines[i].at, score };
  }
  return best?.at ?? null;
}
