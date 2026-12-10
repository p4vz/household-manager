import "server-only";
import { z } from "zod";
import { getApiKey, type KeyTestResult } from "@/core/ai/keys";
import { runGeminiAudioStructured } from "@/core/ai/run";
import { outboundFetch } from "@/core/net/outbound";
import { parseTimecode } from "./lrc";

/**
 * Song recognition for the Lyrics tab. The browser records a short clip
 * only when someone taps the mic; the clip is passed through in memory and
 * dropped. It is never written to disk or the database and never logged.
 *
 * AudD (api.audd.io, token in Settings > Kitchen screen > Song lyrics or
 * AUDD_API_TOKEN) goes first when set: it is a real fingerprint match and
 * says where in the song the clip started. Gemini (the Gemini API key in
 * Settings > AI) is used when there is no AudD token, or AudD can't name the
 * song or isn't working. Gemini also reports a few words it heard, so the
 * lyrics can be lined up without a timecode.
 */

export const MAX_CLIP_BYTES = 2 * 1024 * 1024;

export type RecognizedSong = {
  title: string;
  artist: string;
  album: string | null;
  /** Where in the song the clip started, in seconds (null if unknown). */
  offset: number | null;
  /** A few words sung in the clip (Gemini only), to line up the lyrics when there's no offset. Never shown. */
  heard?: string | null;
  via: "audd" | "gemini";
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
  return { ok: true, song: { title, artist, album: str(r.album), offset: parseTimecode(r.timecode), via: "audd" } };
}

/** True when some recognizer can run: an AudD token or a Gemini key. */
export async function recognitionConfigured(): Promise<boolean> {
  return Boolean((await getApiKey("audd")) || (await getApiKey("gemini")));
}

export async function recognizeSong(clip: Blob): Promise<RecognizeResult> {
  const audd = (await getApiKey("audd")) ? await recognizeWithAudd(clip) : null;
  if (audd?.ok && audd.song) return audd;
  if (!(await getApiKey("gemini"))) {
    return audd ?? { ok: false, reason: "no_key", message: "Song recognition isn't set up yet. Add a Gemini key in Settings > AI, or an AudD token in Settings > Kitchen screen." };
  }
  const gemini = await recognizeWithGemini(clip);
  // If Gemini fails too, AudD's own answer (a clear "no match" or its error) is the better one to show.
  if (!gemini.ok && audd) return audd;
  return gemini;
}

const GeminiSong = z.object({
  found: z.boolean().describe("true only if you are confident which recorded song this is"),
  title: z.string().max(200).nullable(),
  artist: z.string().max(200).nullable(),
  album: z.string().max(200).nullable(),
  heardWords: z.string().max(200).nullable().describe("up to 12 consecutive sung words you clearly heard, or null if none"),
  offsetSeconds: z.number().min(0).max(3600).nullable().describe("your best estimate of where in the original song the clip starts, or null"),
});

/** Gemini's answer into a song. Exported for tests. */
export function fromGemini(out: z.infer<typeof GeminiSong>): RecognizeResult {
  const title = str(out.title);
  const artist = str(out.artist);
  if (!out.found || !title || !artist) return { ok: true, song: null };
  return {
    ok: true,
    song: { title, artist, album: str(out.album), offset: out.offsetSeconds ?? null, heard: str(out.heardWords), via: "gemini" },
  };
}

/** Gemini can't read WebM; the browser sends WAV, so only safe types are named. */
function audioType(clip: Blob): string {
  const t = clip.type.split(";")[0].trim().toLowerCase();
  return ["audio/wav", "audio/x-wav", "audio/mpeg", "audio/mp3", "audio/aac", "audio/ogg", "audio/flac", "audio/mp4", "audio/webm"].includes(t) ? t : "audio/wav";
}

async function recognizeWithGemini(clip: Blob): Promise<RecognizeResult> {
  try {
    const out = await runGeminiAudioStructured({
      system:
        "You identify commercially released songs from a short recording made in a room (music from a speaker, maybe with talking). " +
        "Answer only about the audio. If you are not confident, set found to false. Do not guess a song from a few common words.",
      task: "Which song is playing in this recording? Give its title, main artist and album, a few words you heard sung, and where in the song the recording starts.",
      audio: { data: Buffer.from(await clip.arrayBuffer()), mediaType: audioType(clip) },
      schema: GeminiSong,
    });
    return fromGemini(out);
  } catch (err) {
    // Only the error's kind: never the clip, the key or the provider's response.
    console.warn(`[lyrics] Gemini recognition failed (${err instanceof Error ? err.name : "error"})`);
    return { ok: false, reason: "unavailable", message: "Song recognition isn't working right now. Try again in a minute." };
  }
}

async function recognizeWithAudd(clip: Blob): Promise<RecognizeResult> {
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
