"use server";

import { z } from "zod";
import { kioskAction } from "@/core/actions/kiosk-action";
import { lineMatchingHeard } from "@/core/music/lrc";
import { findLyrics, type SongLyrics } from "@/core/music/lyrics";
import { MAX_CLIP_BYTES, recognizeSong, type RecognizedSong } from "@/core/music/recognize";
import { rateLimit } from "@/core/net/rate-limit";

/**
 * The Lyrics tab, on the kitchen screen and in the phone app: name the song
 * playing from a short mic clip, then fetch its words. The clip goes to
 * AudD and/or Gemini in memory and is dropped (never stored or logged). Each
 * call is billed, so calls are capped per screen or member and for the household.
 */

export type IdentifySongResult =
  | { status: "found"; song: Omit<RecognizedSong, "heard">; lyrics: SongLyrics | null }
  | { status: "no_match" }
  | { status: "error"; message: string };

const HOUR = 60 * 60_000;
const PER_CALLER_PER_HOUR = 30;
const HOUSEHOLD_PER_DAY = 150;

const clipInput = z.object({
  clip: z.instanceof(Blob).refine((f) => f.size > 1_000 && f.size <= MAX_CLIP_BYTES, "The recording is too short or too long."),
});

export const identifySongAction = kioskAction("lyrics.listen", clipInput, async ({ clip }, actor): Promise<IdentifySongResult> => {
  const caller = actor.kind === "member" ? `member:${actor.user.owner}` : `kiosk:${actor.device.id}`;
  if (!rateLimit(`lyrics:${caller}`, PER_CALLER_PER_HOUR, HOUR) || !rateLimit("lyrics:household", HOUSEHOLD_PER_DAY, 24 * HOUR)) {
    return { status: "error", message: "That's a lot of songs for now. Try again a bit later." };
  }
  const recognized = await recognizeSong(clip);
  if (!recognized.ok) return { status: "error", message: recognized.message };
  if (!recognized.song) return { status: "no_match" };
  const { heard, ...song } = recognized.song;
  const lyrics = await findLyrics(song.title, song.artist);
  // Gemini gives no exact timecode: line the words up with what it heard
  // instead (the heard words fall somewhere in the 10-second clip, so start
  // a few seconds before their line). Its own estimate is the fallback.
  if (song.via === "gemini" && heard && lyrics?.synced) {
    const at = lineMatchingHeard(lyrics.synced, heard);
    if (at !== null) song.offset = Math.max(0, at - 4);
  }
  return { status: "found", song, lyrics };
});
