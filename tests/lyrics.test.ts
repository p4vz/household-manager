import { describe, expect, it, vi } from "vitest";
import { currentLineIndex, parseLrc, parseTimecode, pickLyrics } from "@/core/music/lrc";

vi.mock("server-only", () => ({}));

describe("LRC parsing", () => {
  it("reads stamped lines in time order, repeats multi-stamp lines and drops tags", () => {
    const lines = parseLrc("[ar:Someone]\n[00:12.50] Hello there\n[00:05.00][01:00.25]Chorus\n\n[00:20]\nno stamp");
    expect(lines).toEqual([
      { at: 5, text: "Chorus" },
      { at: 12.5, text: "Hello there" },
      { at: 20, text: "" },
      { at: 60.25, text: "Chorus" },
    ]);
  });

  it("understands three-digit fractions", () => {
    expect(parseLrc("[01:02.345]x")[0].at).toBeCloseTo(62.345);
  });
});

describe("AudD timecodes", () => {
  it("parses MM:SS and H:MM:SS", () => {
    expect(parseTimecode("02:32")).toBe(152);
    expect(parseTimecode("1:02:03")).toBe(3723);
    expect(parseTimecode("abc")).toBeNull();
    expect(parseTimecode(undefined)).toBeNull();
  });
});

describe("following along", () => {
  const lines = parseLrc("[00:05]a\n[00:10]b\n[00:15]c");
  it("finds the line playing", () => {
    expect(currentLineIndex(lines, 2)).toBe(-1);
    expect(currentLineIndex(lines, 5)).toBe(0);
    expect(currentLineIndex(lines, 12)).toBe(1);
    expect(currentLineIndex(lines, 99)).toBe(2);
  });
});

describe("choosing lyrics", () => {
  const plain = { trackName: "Shape of You", artistName: "Ed Sheeran", plainLyrics: "words" };
  const synced = { ...plain, syncedLyrics: "[00:01]words" };
  const other = { trackName: "Perfect", artistName: "Ed Sheeran", syncedLyrics: "[00:01]x" };
  it("prefers synced lyrics of the same song", () => {
    expect(pickLyrics([other, plain, synced], "Shape of You", "Ed Sheeran")).toBe(synced);
  });
  it("ignores other songs and empty entries", () => {
    expect(pickLyrics([other, { trackName: "Shape of You", artistName: "Ed Sheeran" }], "Shape of You", "Ed Sheeran")).toBeNull();
  });
  it("tolerates featured artists and remaster notes", () => {
    const hit = { trackName: "Shape of You (Remastered)", artistName: "Ed Sheeran", plainLyrics: "w" };
    expect(pickLyrics([hit], "Shape of You", "Ed Sheeran feat. Someone")).toBe(hit);
  });
});

describe("AudD answers", async () => {
  const { toRecognizeResult } = await import("@/core/music/recognize");
  it("reads a match", () => {
    expect(toRecognizeResult({ status: "success", result: { artist: "A", title: "T", album: "Al", timecode: "01:10" } })).toEqual({
      ok: true,
      song: { title: "T", artist: "A", album: "Al", offset: 70, via: "audd" },
    });
  });
  it("treats an empty result as no match", () => {
    expect(toRecognizeResult({ status: "success", result: null })).toEqual({ ok: true, song: null });
    expect(toRecognizeResult({ status: "success", result: [] })).toEqual({ ok: true, song: null });
  });
  it("names a refused token without echoing AudD's message", () => {
    const r = toRecognizeResult({ status: "error", error: { error_code: 900, error_message: "secret echo" } });
    expect(r).toMatchObject({ ok: false, reason: "bad_key" });
    expect(JSON.stringify(r)).not.toContain("secret echo");
  });
});

describe("Gemini answers", async () => {
  const { fromGemini } = await import("@/core/music/recognize");
  const base = { album: null, heardWords: null, offsetSeconds: null };
  it("needs confidence, a title and an artist", () => {
    expect(fromGemini({ ...base, found: false, title: "T", artist: "A" })).toEqual({ ok: true, song: null });
    expect(fromGemini({ ...base, found: true, title: "T", artist: null })).toEqual({ ok: true, song: null });
    expect(fromGemini({ ...base, found: true, title: "T", artist: "A", heardWords: "hello there", offsetSeconds: 30 })).toEqual({
      ok: true,
      song: { title: "T", artist: "A", album: null, offset: 30, heard: "hello there", via: "gemini" },
    });
  });
});

describe("lining up heard words", async () => {
  const { lineMatchingHeard } = await import("@/core/music/lrc");
  const lines = parseLrc("[00:10]walking down the road tonight\n[00:15]under silver moon\n[00:20]never coming home again");
  it("finds the line, across a line break", () => {
    expect(lineMatchingHeard(lines, "never coming home")).toBe(20);
    expect(lineMatchingHeard(lines, "road tonight under silver")).toBe(10);
  });
  it("refuses weak matches", () => {
    expect(lineMatchingHeard(lines, "the")).toBeNull();
    expect(lineMatchingHeard(lines, "something else entirely here")).toBeNull();
  });
});
