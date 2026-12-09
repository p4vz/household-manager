import "server-only";
import { getApiKey, type KeyTestResult } from "@/core/ai/keys";
import { outboundFetch } from "@/core/net/outbound";
import { parseTimecode } from "./lrc";

/**
 * Song recognition for the Lyrics tab, through AudD (api.audd.io). The
 * browser records a short clip only when someone taps the mic; the clip is
 * passed straight through to AudD in memory and dropped. It is never
 * written to disk or the database and never logged. Only the AudD token
 * (Settings > Kitchen screen > Song lyrics, or AUDD_API_TOKEN) goes with it.
 */

export const MAX_CLIP_BYTES = 2 * 1024 * 1024;

export type RecognizedSong = {
  title: string;
  artist: string;
  album: string | null;
  /** Where in the song the clip started, in seconds (null if AudD didn't say). */
  offset: number | null;
};

export type RecognizeResult =
  | { ok: true; song: RecognizedSong | null }
  | { ok: false; reason: "no_key" | "bad_key" | "quota" | "bad_audio" | "unavailable"; message: string };

const ENDPOINT = "https://api.audd.io/";

type AuddBody = {
  status?: string;
  error?: { error_code?: number; error_message?: string };
  result?: { artist?: unknown; title?: unknown; album?: unknown; timecode?: unknown } | null | unknown[];
};

function str(v: unknown, max = 200): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}

/** AudD's answer into a song, or null for no match. Exported for tests. */
export function toRecognizeResult(body: AuddBody): RecognizeResult {
  if (body.status === "error") {
    const code = body.error?.error_code;
    if (code === 900 || code === 901) return { ok: false, reason: "bad_key", message: "The AudD token was refused. Check it in Settings > Kitchen screen." };
    if (code === 902) return { ok: false, reason: "quota", message: "The AudD plan has run out of requests for now." };
    if (code === 300 || code === 400 || code === 500 || code === 700) return { ok: false, reason: "bad_audio", message: "The recording didn't come through. Try again closer to the speaker." };
    return { ok: false, reason: "unavailable", message: "Song recognition isn't working right now. Try again in a minute." };
  }
  const r = body.result;
  if (!r || Array.isArray(r)) return { ok: true, song: null };
  const title = str(r.title);
  const artist = str(r.artist);
  if (!title || !artist) return { ok: true, song: null };
  return { ok: true, song: { title, artist, album: str(r.album), offset: parseTimecode(r.timecode) } };
}

export async function recognizeSong(clip: Blob): Promise<RecognizeResult> {
  const token = await getApiKey("audd");
  if (!token) return { ok: false, reason: "no_key", message: "Song recognition isn't set up yet. Add an AudD token in Settings > Kitchen screen." };
  const form = new FormData();
  form.set("api_token", token);
  form.set("file", clip, "clip");
  try {
    const res = await outboundFetch(ENDPOINT, { method: "POST", body: form, cache: "no-store", signal: AbortSignal.timeout(20_000) });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, reason: "unavailable", message: "Song recognition isn't working right now. Try again in a minute." };
    }
    return toRecognizeResult((await res.json()) as AuddBody);
  } catch {
    return { ok: false, reason: "unavailable", message: "Couldn't reach the song recognition service. Try again in a minute." };
  }
}

/**
 * Checks a token without sending audio: AudD answers "no file" (#700) to a
 * good token and "invalid token" (#900) to a bad one. Only the outcome is
 * reported, never AudD's response body.
 */
export async function testAuddToken(token: string): Promise<KeyTestResult> {
  const form = new FormData();
  form.set("api_token", token);
  let body: AuddBody;
  try {
    const res = await outboundFetch(ENDPOINT, { method: "POST", body: form, cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, message: `AudD answered HTTP ${res.status}. Try again later.` };
    }
    body = (await res.json()) as AuddBody;
  } catch {
    return { ok: false, message: "Couldn't reach AudD. Try again in a minute." };
  }
  const code = body.error?.error_code;
  if (code === 900 || code === 901) return { ok: false, rejected: true, message: "AudD rejected this token." };
  if (code === 902) return { ok: true, message: "Token accepted, but the AudD plan has no requests left." };
  return { ok: true, message: "Token works." };
}
