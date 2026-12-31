import "server-only";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { APICallError, generateText, isStepCount, Output } from "ai";
import { z } from "zod";
import { runClaudeCodeStructured } from "./claude-code";
import { getApiKey } from "./keys";
import { outboundFetch } from "@/core/net/outbound";
import { languageModel, webSearchTools } from "./provider";
import type { Sanitized } from "./sanitize";
import type { AiSettings, AiTier } from "./settings";
import { getAiSettings } from "./store";

/**
 * Claude goes through the household's subscription first (Claude Code via
 * the Agent SDK, token from `claude setup-token`), and falls back to the
 * Anthropic API key when the subscription call fails (usage limit, expired
 * token, outage) and a key is saved. Gemini always uses its API key.
 *
 * Returns the subscription result, or null when the API path should run.
 */
async function viaSubscription<T>(
  settings: AiSettings,
  call: (token: string) => Promise<T>,
): Promise<{ value: T } | null> {
  if (settings.provider !== "anthropic") return null;
  const token = await getApiKey("claude_subscription");
  if (!token) return null;
  try {
    return { value: await call(token) };
  } catch (err) {
    if (!(await getApiKey("anthropic"))) throw err;
    console.warn(`[ai] ${err instanceof Error ? err.message : "subscription call failed"}; using the API key instead`);
    return null;
  }
}

/** For small jobs. On 2026-12-31 it answered in under a second while gemini-flash-latest didn't answer at all, so it goes first. */
const GEMINI_QUICK = "gemini-flash-lite-latest";
const geminiOrder = (settings: AiSettings, tier: AiTier) => [...new Set([GEMINI_QUICK, settings.models.gemini[tier]])];
/** Models that just failed, and until when to leave them alone. */
const resting = new Map<string, number>();

/** One small Gemini job. No retries: another model or provider is quicker than waiting. */
async function quickGemini<S extends z.ZodType>(o: { model: string; apiKey: string; system: string; prompt: string; schema: S; ms: number }): Promise<z.infer<S>> {
  const r = await generateText({
    model: createGoogleGenerativeAI({ apiKey: o.apiKey, fetch: outboundFetch })(o.model),
    system: o.system,
    prompt: o.prompt,
    output: Output.object({ schema: o.schema }),
    // Small jobs; thinking longer only makes people wait.
    reasoning: "low",
    maxRetries: 0,
    abortSignal: AbortSignal.timeout(o.ms),
  });
  return r.output as z.infer<S>;
}

/** Why a call failed, without the provider's text, which can repeat the request. */
const failure = (err: unknown) => (APICallError.isInstance(err) && err.statusCode ? `HTTP ${err.statusCode}` : err instanceof Error && /abort|timeout/i.test(`${err.name} ${err.message}`) ? "no answer in time" : err instanceof Error ? err.name : "unknown");

/** Whether each Gemini model the app uses really answers, with how long it took. Sends no household data. */
export async function tryGemini(apiKey: string): Promise<{ model: string; seconds: number; problem: string | null }[]> {
  const settings = await getAiSettings();
  return Promise.all(
    geminiOrder(settings, "fast").map(async (model) => {
      const started = Date.now();
      const seconds = () => Math.round((Date.now() - started) / 100) / 10;
      try {
        await quickGemini({ model, apiKey, system: "Answer in JSON.", prompt: "Name one color of the rainbow.", schema: z.object({ color: z.string() }), ms: 20_000 });
        return { model, seconds: seconds(), problem: null };
      } catch (err) {
        return { model, seconds: seconds(), problem: failure(err) };
      }
    }),
  );
}

/**
 * The one entry point for AI calls. Both providers receive the identical
 * system prompt and the identical sanitized JSON payload, and must return
 * an object matching `schema`.
 */
export async function runStructured<S extends z.ZodType, P>(opts: {
  tier: AiTier;
  system: string;
  task: string;
  payload: Sanitized<P>;
  schema: S;
  /** For long answers. The subscription call gives up after 3 minutes otherwise. */
  timeoutMs?: number;
  /** Small, frequent jobs: use Gemini when its key is saved, else the chosen provider. */
  prefer?: "gemini";
}): Promise<z.infer<S>> {
  const settings = await getAiSettings();
  const prompt = `${opts.task}\n\nDATA (JSON):\n${JSON.stringify(opts.payload)}`;
  const geminiKey = opts.prefer === "gemini" && settings.provider !== "gemini" ? await getApiKey("gemini") : null;
  if (geminiKey) {
    for (const model of geminiOrder(settings, opts.tier)) {
      if ((resting.get(model) ?? 0) > Date.now()) continue;
      const started = Date.now();
      try {
        return await quickGemini({ model, apiKey: geminiKey, system: opts.system, prompt, schema: opts.schema, ms: 15_000 });
      } catch (err) {
        resting.set(model, Date.now() + 15 * 60_000);
        console.warn(`[ai] ${model} failed after ${Math.round((Date.now() - started) / 1000)} s (${failure(err)}); trying the next one`);
      }
    }
  }
  const sub = await viaSubscription(settings, (token) =>
    runClaudeCodeStructured({
      token,
      model: settings.models.anthropic[opts.tier],
      system: opts.system,
      prompt,
      schema: opts.schema,
      timeoutMs: opts.timeoutMs,
    }),
  );
  if (sub) return sub.value;
  const result = await generateText({
    model: await languageModel(settings, opts.tier),
    system: opts.system,
    prompt,
    output: Output.object({ schema: opts.schema }),
    maxRetries: 2,
  });
  return result.output as z.infer<S>;
}

/**
 * Structured answer about one picture. Used only where a person explicitly
 * sends a photo to be read (adding a new card from a photo of its front);
 * nothing else in the app sends pictures to a provider. The text side is
 * the same sanitized JSON as runStructured.
 */
export async function runVisionStructured<S extends z.ZodType, P>(opts: {
  tier: AiTier;
  system: string;
  task: string;
  payload: Sanitized<P>;
  image: { data: Buffer; mediaType: "image/jpeg" | "image/png" | "image/webp" };
  schema: S;
}): Promise<z.infer<S>> {
  const settings = await getAiSettings();
  const prompt = `${opts.task}\n\nDATA (JSON):\n${JSON.stringify(opts.payload)}`;
  const sub = await viaSubscription(settings, (token) =>
    runClaudeCodeStructured({
      token,
      model: settings.models.anthropic[opts.tier],
      system: opts.system,
      prompt,
      image: opts.image,
      schema: opts.schema,
    }),
  );
  if (sub) return sub.value;
  const result = await generateText({
    model: await languageModel(settings, opts.tier),
    system: opts.system,
    messages: [
      {
        role: "user",
        content: [
          { type: "image", image: opts.image.data, mediaType: opts.image.mediaType },
          { type: "text", text: prompt },
        ],
      },
    ],
    output: Output.object({ schema: opts.schema }),
    maxRetries: 2,
  });
  return result.output as z.infer<S>;
}

export type WebSource = { url: string; title: string | null };

const ResearchNotes = z.object({
  notes: z.string(),
  sources: z.array(z.object({ url: z.string(), title: z.string().nullable() })),
});

/**
 * Two-step public-web lookup for facts the app keeps on file (card terms).
 *
 * 1. Research: the model searches with the provider's built-in web search
 *    and writes notes. Only the sanitized payload goes out (here, public
 *    card product names), never household data.
 * 2. Extract: a second call without tools turns the notes into `schema`.
 *
 * Splitting the steps works the same on both providers (Gemini does not
 * combine search grounding with a JSON schema on every model) and keeps
 * the structured answer tied to the notes and the sources returned.
 */
export async function runWebResearch<S extends z.ZodType, P>(opts: {
  tier: AiTier;
  system: string;
  task: string;
  payload: Sanitized<P>;
  schema: S;
  /** Search only these domains where the provider supports it (Claude). */
  allowedDomains?: string[];
  maxSearches?: number;
}): Promise<{ output: z.infer<S>; notes: string; sources: WebSource[] }> {
  const settings = await getAiSettings();
  const researchPrompt = `${opts.task}\n\nDATA (JSON):\n${JSON.stringify(opts.payload)}\n\nSearch the web, then write factual notes. Cite the page each fact came from.`;

  const sub = await viaSubscription(settings, async (token) => {
    const domains = opts.allowedDomains?.length ? `\nOnly use pages on these sites: ${opts.allowedDomains.join(", ")}.` : "";
    const research = await runClaudeCodeStructured({
      token,
      model: settings.models.anthropic[opts.tier],
      system: opts.system,
      prompt: `${researchPrompt}${domains}\nUse at most ${opts.maxSearches ?? 5} searches. Return the notes and the URL and title of every page you used.`,
      schema: ResearchNotes,
      webSearch: true,
      // Searches run one a turn, so a longer list needs more of both.
      ...((opts.maxSearches ?? 5) > 6 ? { maxTurns: opts.maxSearches! + 4, timeoutMs: 360_000 } : {}),
    });
    const output = await runClaudeCodeStructured({
      token,
      model: settings.models.anthropic.fast,
      system: EXTRACT_SYSTEM,
      prompt: extractPrompt(opts.task, research.notes, research.sources),
      schema: opts.schema,
    });
    return { output, notes: research.notes, sources: research.sources };
  });
  if (sub) return sub.value;

  const research = await generateText({
    model: await languageModel(settings, opts.tier),
    system: opts.system,
    prompt: researchPrompt,
    tools: await webSearchTools(settings, { allowedDomains: opts.allowedDomains, maxUses: opts.maxSearches }),
    stopWhen: isStepCount(4),
    maxRetries: 2,
  });
  const sources = research.sources
    .filter((s) => s.sourceType === "url")
    .map((s) => ({ url: s.url, title: s.title ?? null }));

  const extract = await generateText({
    model: await languageModel(settings, "fast"),
    system: EXTRACT_SYSTEM,
    prompt: extractPrompt(opts.task, research.text, sources),
    output: Output.object({ schema: opts.schema }),
    maxRetries: 2,
  });
  return { output: extract.output as z.infer<S>, notes: research.text, sources };
}

const EXTRACT_SYSTEM =
  "You convert research notes into JSON. Use only facts stated in the notes. Do not add anything the notes do not say.";

function extractPrompt(task: string, notes: string, sources: WebSource[]): string {
  return `${task}\n\nNOTES:\n${notes}\n\nSOURCES:\n${sources.map((s) => `- ${s.title ?? ""} ${s.url}`).join("\n")}`;
}

/**
 * Names the song in a short audio clip with Gemini (Lyrics tab, when there is
 * no AudD token or AudD doesn't know the song). Always Gemini, whatever the
 * active provider, because Claude can't listen to audio. Only the clip is
 * sent: no household data. Needs the Gemini API key.
 */
export async function runGeminiAudioStructured<S extends z.ZodType>(opts: {
  system: string;
  task: string;
  audio: { data: Buffer; mediaType: string };
  schema: S;
}): Promise<z.infer<S>> {
  const settings = await getAiSettings();
  const result = await generateText({
    model: await languageModel({ ...settings, provider: "gemini" }, "fast"),
    system: opts.system,
    messages: [
      {
        role: "user",
        content: [
          { type: "file", data: opts.audio.data, mediaType: opts.audio.mediaType },
          { type: "text", text: opts.task },
        ],
      },
    ],
    output: Output.object({ schema: opts.schema }),
    maxRetries: 1,
    abortSignal: AbortSignal.timeout(30_000),
  });
  return result.output as z.infer<S>;
}
