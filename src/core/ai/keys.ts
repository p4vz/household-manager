import "server-only";
import { open, seal } from "@/core/secrets/secret-box";
import { deleteSetting, getSetting, setSetting } from "@/core/settings/store";
import { outboundFetch } from "@/core/net/outbound";
import { AI_PROVIDERS, type AiProvider } from "./settings";

/**
 * API keys for the AI providers, plus the Claude subscription token, plus
 * the AudD token that identifies songs for the Lyrics tab (core/music) and
 * the SerpApi key that looks up trip prices (core/net/serpapi).
 *
 * "claude_subscription" is the long-lived token printed by `claude setup-token`
 * (Claude Code's subscription sign-in). With it, Claude calls run through
 * the Claude Agent SDK on the household's own plan (see claude-code.ts);
 * the Anthropic API key, if any, is the backup.
 *
 * A key pasted in Settings is stored in `core_settings` sealed with
 * AES-256-GCM (same secret box as the SimpleFIN access URL) and wins over
 * the environment. GEMINI_API_KEY / ANTHROPIC_API_KEY are the fallback, so
 * an existing Railway setup keeps working with nothing saved.
 *
 * A key is never sent to the browser and never logged. The browser only
 * ever sees a masked hint ("sk-ant-…abcd") worked out at save time.
 */

export const KEY_IDS = ["claude_subscription", "anthropic", "gemini", "audd", "serpapi"] as const;
/** The keys of AI providers (shown under Settings > AI). "audd" is shown under Kitchen screen > Song lyrics, "serpapi" under Connections > Trip prices. */
export const AI_KEY_IDS = ["claude_subscription", "anthropic", "gemini"] as const satisfies readonly KeyId[];
export type KeyId = (typeof KEY_IDS)[number];

const ENV: Record<KeyId, string> = {
  gemini: "GEMINI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  claude_subscription: "CLAUDE_CODE_OAUTH_TOKEN",
  audd: "AUDD_API_TOKEN",
  serpapi: "SERPAPI_KEY",
};

const settingKey = (provider: KeyId) => `ai.key.${provider}`;

type Stored = { sealed: string; hint: string; savedAt: string };

export type ApiKeyStatus = {
  provider: KeyId;
  /** Which key calls use: the one saved in the app, the environment's, or none. */
  source: "app" | "env" | null;
  hint: string | null;
  savedAt: string | null;
  /** True when an environment key is also set (used if the app key is removed). */
  envAlsoSet: boolean;
};

/** "sk-ant-api03-…" -> "sk-ant-…abcd"; "AIza…" -> "AIza…abcd". Never more than 4 trailing characters. */
export function maskApiKey(key: string): string {
  const k = key.trim();
  if (k.length < 12) return "…";
  const prefix = k.startsWith("sk-ant-") ? "sk-ant-" : k.startsWith("sk-") ? "sk-" : k.startsWith("AIza") ? "AIza" : "";
  return `${prefix}…${k.slice(-4)}`;
}

/** Light shape check. Providers decide validity; this only catches pasting the wrong thing. */
export function checkApiKeyShape(provider: KeyId, key: string): string | null {
  if (key.length < 20 || key.length > 400) return "That doesn't look like an API key (wrong length).";
  if (/\s/.test(key)) return "API keys don't contain spaces or line breaks.";
  if (provider === "claude_subscription" && !key.startsWith("sk-ant-oat")) {
    return "Subscription tokens from claude setup-token start with sk-ant-oat.";
  }
  if (provider === "anthropic" && key.startsWith("sk-ant-oat")) {
    return "That is a subscription token. Paste it in the Claude subscription field instead.";
  }
  if (provider === "anthropic" && !key.startsWith("sk-ant-")) return "Claude API keys start with sk-ant-.";
  if (provider === "gemini" && key.startsWith("sk-")) return "That looks like a Claude or OpenAI key, not a Gemini key.";
  if (provider === "audd" && !/^[A-Za-z0-9]+$/.test(key)) return "AudD API tokens are letters and digits only.";
  if (provider === "serpapi" && !/^[A-Za-z0-9]+$/.test(key)) return "SerpApi keys are letters and digits only.";
  return null;
}

async function readStored(provider: KeyId): Promise<Stored | null> {
  const v = (await getSetting(settingKey(provider))) as Partial<Stored> | undefined;
  return v && typeof v.sealed === "string" && v.sealed ? (v as Stored) : null;
}

/** The key calls should use, or null. Server-only; never return this to a client. */
export async function getApiKey(provider: KeyId): Promise<string | null> {
  const stored = await readStored(provider);
  if (stored) {
    try {
      return open(stored.sealed);
    } catch {
      // AUTH_SECRET rotated or the value is damaged: fall through to the env key.
    }
  }
  return process.env[ENV[provider]] || null;
}

export async function saveApiKey(provider: KeyId, key: string): Promise<void> {
  const k = key.trim();
  await setSetting(settingKey(provider), {
    sealed: seal(k),
    hint: maskApiKey(k),
    savedAt: new Date().toISOString(),
  } satisfies Stored);
}

export async function removeApiKey(provider: KeyId): Promise<void> {
  await deleteSetting(settingKey(provider));
}

export async function apiKeyStatus(provider: KeyId): Promise<ApiKeyStatus> {
  const env = process.env[ENV[provider]] || "";
  const stored = await readStored(provider);
  if (stored) return { provider, source: "app", hint: stored.hint, savedAt: stored.savedAt, envAlsoSet: Boolean(env) };
  if (env) return { provider, source: "env", hint: maskApiKey(env), savedAt: null, envAlsoSet: true };
  return { provider, source: null, hint: null, savedAt: null, envAlsoSet: false };
}

export async function allApiKeyStatus(): Promise<Record<KeyId, ApiKeyStatus>> {
  const entries = await Promise.all(KEY_IDS.map(async (p) => [p, await apiKeyStatus(p)] as const));
  return Object.fromEntries(entries) as Record<KeyId, ApiKeyStatus>;
}

/** True when this provider can be called: Claude by subscription token or API key, Gemini by API key. */
export async function providerConfigured(provider: AiProvider): Promise<boolean> {
  if (provider === "anthropic" && (await getApiKey("claude_subscription"))) return true;
  return Boolean(await getApiKey(provider));
}

/** True when at least one provider can be called (saved or from the environment). */
export async function aiConfigured(): Promise<boolean> {
  for (const p of AI_PROVIDERS) if (await providerConfigured(p)) return true;
  return false;
}

/** `rejected`: the provider refused the credential itself (not a network or rate-limit problem). */
export type KeyTestResult = { ok: boolean; message: string; rejected?: boolean };

/**
 * Checks a key by listing the provider's models, which spends no tokens. For
 * Gemini it also asks each model one tiny question. No household data is sent. Only the HTTP status is reported back, never the
 * provider's response body (which could echo the request).
 */
export async function testApiKey(provider: KeyId, key?: string): Promise<KeyTestResult> {
  const k = key?.trim() || (await getApiKey(provider));
  if (!k) return { ok: false, message: "No key to test. Paste one first." };
  if (provider === "claude_subscription") {
    const { testSubscriptionToken } = await import("./claude-code");
    return testSubscriptionToken(k);
  }
  if (provider === "audd") {
    const { testAuddToken } = await import("@/core/music/recognize");
    return testAuddToken(k);
  }
  if (provider === "serpapi") {
    const { testSerpApiKey } = await import("@/core/net/serpapi");
    return testSerpApiKey(k);
  }
  let res: Response;
  try {
    res =
      provider === "anthropic"
        ? await outboundFetch("https://api.anthropic.com/v1/models?limit=1", {
            headers: { "x-api-key": k, "anthropic-version": "2023-06-01" },
            signal: AbortSignal.timeout(15_000),
          })
        : await outboundFetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", {
            headers: { "x-goog-api-key": k },
            signal: AbortSignal.timeout(15_000),
          });
  } catch {
    return { ok: false, message: "Couldn't reach the provider. Try again in a minute." };
  }
  await res.body?.cancel().catch(() => undefined);
  if (res.ok && provider === "gemini") {
    // A valid key says nothing about whether the models answer, so ask each one something tiny.
    const { tryGemini } = await import("./run");
    const said = (await tryGemini(k)).map((m) => `${m.model} ${m.problem ? `failed (${m.problem}, ${m.seconds} s)` : `answered in ${m.seconds} s`}`);
    return { ok: true, message: `Key works. ${said.join("; ")}.` };
  }
  if (res.ok) return { ok: true, message: "Key works." };
  if (res.status === 401 || res.status === 403 || res.status === 400) {
    return { ok: false, rejected: true, message: `The provider rejected this key (HTTP ${res.status}).` };
  }
  if (res.status === 429) return { ok: true, message: "Key accepted, but the provider is rate limiting right now." };
  return { ok: false, message: `The provider answered HTTP ${res.status}. Try again later.` };
}
