"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { currentLineIndex, type LyricLine } from "@/core/music/lrc";

/**
 * The Lyrics tab (kitchen screen and phone app). Tap Listen: the browser
 * records about 10 seconds from the mic, the server names the song and
 * fetches its words, and synced lyrics follow along from where the song was
 * when the clip started. The mic is opened only on a tap and closed as soon
 * as the clip is taken; nothing is kept.
 */

type Song = { title: string; artist: string; album: string | null; offset: number | null; via: "audd" | "gemini" };
type Lyrics = { synced: LyricLine[] | null; plain: string | null; instrumental: boolean; duration: number | null };
export type IdentifyResult = { status: "found"; song: Song; lyrics: Lyrics | null } | { status: "no_match" } | { status: "error"; message: string };

type Phase =
  | { kind: "idle" }
  | { kind: "listening"; startedAt: number }
  | { kind: "naming" }
  | { kind: "found"; song: Song; lyrics: Lyrics | null; /** performance.now() when the song was at `song.offset`. */ anchor: number }
  | { kind: "no_match" }
  | { kind: "error"; message: string };

const CLIP_MS = 10_000;
/** The kitchen screen dims after a while untouched; following lyrics counts as use. */
export const KIOSK_ACTIVITY_EVENT = "hm:kiosk-activity";

function pickMime(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  for (const t of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]) if (MediaRecorder.isTypeSupported(t)) return t;
  return undefined;
}

/**
 * The recording as 16 kHz mono WAV: every recognizer reads WAV (Gemini can't
 * read the WebM that Chrome records), and 10 seconds is only ~320 KB.
 * Falls back to the original recording if the browser can't decode it.
 */
async function toWav(clip: Blob): Promise<Blob> {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx || typeof OfflineAudioContext === "undefined") return clip;
    const ctx = new Ctx();
    const decoded = await ctx.decodeAudioData(await clip.arrayBuffer());
    void ctx.close();
    const rate = 16_000;
    const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * rate), rate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start();
    const pcm = (await offline.startRendering()).getChannelData(0);
    const out = new DataView(new ArrayBuffer(44 + pcm.length * 2));
    const text = (at: number, s: string) => [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
    text(0, "RIFF");
    out.setUint32(4, 36 + pcm.length * 2, true);
    text(8, "WAVEfmt ");
    out.setUint32(16, 16, true);
    out.setUint16(20, 1, true);
    out.setUint16(22, 1, true);
    out.setUint32(24, rate, true);
    out.setUint32(28, rate * 2, true);
    out.setUint16(32, 2, true);
    out.setUint16(34, 16, true);
    text(36, "data");
    out.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
    return new Blob([out.buffer], { type: "audio/wav" });
  } catch {
    return clip;
  }
}

function micError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "The microphone is blocked. Allow it for this site in the browser's settings, then tap Listen again.";
  if (name === "NotFoundError") return "No microphone found on this device.";
  return "Couldn't use the microphone. Try again.";
}

export function LyricsPanel({ identify, configured, large = false }: { identify: (input: { clip: Blob }) => Promise<IdentifyResult>; configured: boolean; large?: boolean }) {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [nudge, setNudge] = useState(0);
  const [now, setNow] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const cancelled = useRef(false);

  const stopMic = () => {
    const r = recorder.current;
    recorder.current = null;
    if (r && r.state !== "inactive") r.stop();
    r?.stream.getTracks().forEach((t) => t.stop());
  };
  useEffect(() => () => {
    cancelled.current = true;
    stopMic();
  }, []);

  const listen = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setPhase({ kind: "error", message: "This browser can't record from the microphone." });
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
    } catch (err) {
      setPhase({ kind: "error", message: micError(err) });
      return;
    }
    cancelled.current = false;
    const mime = pickMime();
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 64_000 } : undefined);
    recorder.current = rec;
    const chunks: Blob[] = [];
    let startedAt = performance.now();
    rec.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    rec.onstart = () => {
      startedAt = performance.now();
      setPhase({ kind: "listening", startedAt });
    };
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      if (cancelled.current) return;
      const recorded = new Blob(chunks, { type: rec.mimeType || mime || "audio/webm" });
      chunks.length = 0;
      setPhase({ kind: "naming" });
      try {
        const clip = await toWav(recorded);
        if (cancelled.current) return;
        const res = await identify({ clip });
        if (cancelled.current) return;
        if (res.status === "found") {
          setNudge(0);
          setPhase({ kind: "found", song: res.song, lyrics: res.lyrics, anchor: startedAt });
        } else if (res.status === "no_match") setPhase({ kind: "no_match" });
        else setPhase({ kind: "error", message: res.message });
      } catch {
        if (!cancelled.current) setPhase({ kind: "error", message: "Something went wrong. Try again." });
      }
    };
    rec.start();
    setTimeout(() => {
      if (recorder.current === rec && rec.state === "recording") {
        rec.stop();
        recorder.current = null;
      }
    }, CLIP_MS);
  }, [identify]);

  const cancel = () => {
    cancelled.current = true;
    stopMic();
    setPhase({ kind: "idle" });
  };

  // Clock for the countdown and the synced highlight.
  const following = phase.kind === "found" && Boolean(phase.lyrics?.synced) && phase.song.offset !== null;
  useEffect(() => {
    if (phase.kind !== "listening" && !following) return;
    const tick = setInterval(() => setNow(performance.now()), 200);
    const awake = following ? setInterval(() => window.dispatchEvent(new Event(KIOSK_ACTIVITY_EVENT)), 20_000) : null;
    return () => {
      clearInterval(tick);
      if (awake) clearInterval(awake);
    };
  }, [phase.kind, following]);

  const text = large ? "text-2xl" : "text-lg";
  const listenButton = (label: string) => (
    <button
      type="button"
      onClick={() => void listen()}
      disabled={!configured}
      className={`rounded-full bg-sky-600 px-6 font-semibold text-white shadow disabled:opacity-50 ${large ? "min-h-16 text-2xl" : "min-h-12 text-lg"}`}
    >
      🎤 {label}
    </button>
  );

  if (phase.kind === "listening") {
    const left = Math.max(0, Math.ceil((CLIP_MS - (now - phase.startedAt)) / 1000));
    return (
      <Centered>
        <div className={`animate-pulse ${large ? "text-7xl" : "text-5xl"}`}>🎵</div>
        <p className={`${text} font-semibold`}>Listening… {left > 0 ? `${left}s` : ""}</p>
        <p className="opacity-70">Hold it near the speaker.</p>
        <button type="button" onClick={cancel} className="min-h-12 rounded-xl border px-4">
          Cancel
        </button>
      </Centered>
    );
  }
  if (phase.kind === "naming") {
    return (
      <Centered>
        <div className={large ? "text-7xl" : "text-5xl"}>🔎</div>
        <p className={`${text} font-semibold`}>Finding the song…</p>
      </Centered>
    );
  }
  if (phase.kind === "found") {
    return (
      <FoundSong
        phase={phase}
        now={now}
        nudge={nudge}
        setNudge={setNudge}
        large={large}
        again={listenButton("Listen again")}
        clear={() => setPhase({ kind: "idle" })}
      />
    );
  }
  return (
    <Centered>
      <div className={large ? "text-7xl" : "text-5xl"}>🎶</div>
      {phase.kind === "no_match" ? (
        <p className={`${text} font-semibold`}>Couldn&apos;t name that song. Try again a bit closer to the speaker, or when the singing starts.</p>
      ) : phase.kind === "error" ? (
        <p className={`${text} font-semibold text-red-700`}>{phase.message}</p>
      ) : (
        <p className={`${text} font-semibold`}>What&apos;s playing? Tap Listen and the words show up here.</p>
      )}
      {configured ? (
        listenButton(phase.kind === "idle" ? "Listen" : "Try again")
      ) : (
        <p className="max-w-sm text-sm opacity-70">Song recognition isn&apos;t set up yet. A member adds a Gemini key in Settings &gt; AI, or an AudD token in Settings &gt; Kitchen screen &gt; Song lyrics.</p>
      )}
      <p className="max-w-sm text-xs opacity-60">The mic records about 10 seconds only when you tap. The clip is used to name the song and isn&apos;t kept.</p>
    </Centered>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full min-h-64 flex-col items-center justify-center gap-4 p-4 text-center">{children}</div>;
}

function FoundSong({
  phase,
  now,
  nudge,
  setNudge,
  large,
  again,
  clear,
}: {
  phase: Extract<Phase, { kind: "found" }>;
  now: number;
  nudge: number;
  setNudge: (fn: (n: number) => number) => void;
  large: boolean;
  again: React.ReactNode;
  clear: () => void;
}) {
  const { song, lyrics } = phase;
  const synced = lyrics?.synced ?? null;
  const canFollow = Boolean(synced) && song.offset !== null;
  const position = canFollow ? (song.offset ?? 0) + (now - phase.anchor) / 1000 + nudge : 0;
  const index = canFollow && synced ? currentLineIndex(synced, position) : -1;
  const lastAt = synced?.at(-1)?.at ?? 0;
  const over = canFollow && (lyrics?.duration ? position > lyrics.duration + 3 : position > lastAt + 25);

  const box = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLParagraphElement | null)[]>([]);
  useEffect(() => {
    const el = index >= 0 ? lineRefs.current[index] : null;
    const container = box.current;
    if (!el || !container) return;
    container.scrollTo({ top: el.offsetTop - container.clientHeight / 2 + el.clientHeight / 2, behavior: "smooth" });
  }, [index]);

  const lineSize = large ? "text-3xl" : "text-xl";
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <p className={`truncate font-bold ${large ? "text-2xl" : "text-lg"}`}>{song.title}</p>
          <p className="truncate opacity-70">
            {song.artist}
            {song.album ? ` · ${song.album}` : ""}
          </p>
        </div>
        {canFollow && !over ? (
          <div className="flex items-center gap-1" aria-label="Line up the words">
            <button type="button" onClick={() => setNudge((n) => n - 1)} className="min-h-11 rounded-xl border px-3 text-sm" title="Words are ahead of the song">
              ⏪ 1s
            </button>
            <button type="button" onClick={() => setNudge((n) => n + 1)} className="min-h-11 rounded-xl border px-3 text-sm" title="Words are behind the song">
              1s ⏩
            </button>
          </div>
        ) : null}
        {again}
        <button type="button" onClick={clear} className="min-h-11 rounded-xl border px-3 text-sm">
          Clear
        </button>
      </div>
      {canFollow && song.via === "gemini" && !over ? (
        <p className="text-sm opacity-70">Timing is approximate. If the highlight is off, use ⏪ / ⏩ or Listen again.</p>
      ) : null}
      {over ? <p className="rounded-xl bg-amber-100 px-3 py-2 text-amber-900">The song has probably ended. Tap Listen again for the next one.</p> : null}
      <div ref={box} className="relative min-h-0 flex-1 overflow-y-auto rounded-2xl bg-white px-4 py-6">
        {lyrics?.instrumental && !synced && !lyrics.plain ? (
          <p className={`${lineSize} text-center opacity-70`}>🎼 Instrumental, no words.</p>
        ) : synced ? (
          <div className="space-y-3 text-center">
            {synced.map((l, i) => (
              <p
                key={`${l.at}-${i}`}
                ref={(el) => {
                  lineRefs.current[i] = el;
                }}
                className={`${lineSize} transition-all duration-300 ${
                  !canFollow ? "" : i === index ? "scale-105 font-bold text-slate-900" : i < index ? "text-slate-400" : "text-slate-500"
                }`}
              >
                {l.text || "♪"}
              </p>
            ))}
          </div>
        ) : lyrics?.plain ? (
          <p className={`${large ? "text-2xl" : "text-lg"} whitespace-pre-line text-center leading-relaxed`}>{lyrics.plain}</p>
        ) : (
          <p className={`${lineSize} text-center opacity-70`}>No lyrics found for this song.</p>
        )}
      </div>
      {lyrics && (synced || lyrics.plain) ? <p className="text-right text-xs opacity-50">Lyrics from LRCLIB</p> : null}
    </div>
  );
}
