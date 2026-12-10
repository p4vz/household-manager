import Link from "next/link";
import { recognitionConfigured } from "@/core/music/recognize";
import { LyricsPanel } from "@/components/lyrics/lyrics-panel";
import { identifySongAction } from "../../kiosk/lyrics-actions";

export const metadata = { title: "Lyrics" };

/** Lyrics in the phone app: the same Listen-and-follow panel as the kitchen screen's Lyrics tab. */
export default async function LyricsPage() {
  const ready = await recognitionConfigured();
  return (
    <section className="mx-auto flex h-[calc(100dvh-9rem)] max-w-2xl flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h1 className="text-2xl font-semibold">Lyrics</h1>
        {!ready ? (
          <Link href="/settings#lyrics" className="text-sm underline">
            Set up song recognition
          </Link>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 rounded-2xl border bg-slate-50 p-3">
        <LyricsPanel identify={identifySongAction} configured={ready} />
      </div>
    </section>
  );
}
