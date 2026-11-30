import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { OwnerLabel } from "@/core/auth/allowlist";
import { googleTokenError } from "@/core/google/oauth";
import { outboundFetch } from "@/core/net/outbound";
import { open, seal } from "@/core/secrets/secret-box";
import { deleteSetting, getSetting, setSetting } from "@/core/settings/store";

/**
 * "Connect Google Calendar" in Settings: a member signs in with Google once
 * and the refresh token is kept sealed in the database. It takes the place
 * of the GOOGLE_REFRESH_TOKEN Railway variable (which still works as a
 * fallback), so a sign-in that Google ended can be renewed from the phone
 * without touching Railway or the OAuth Playground.
 *
 * Hosts: accounts.google.com (browser redirect) and oauth2.googleapis.com
 * (token), both on the allowlist. Nothing is ever revoked at Google (see
 * core/google/oauth.ts).
 */
export const CALENDAR_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
];
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const STATE_TTL_MS = 10 * 60_000;
const CONNECTION_KEY = "calendar.google.connection";
const PENDING_KEY = "calendar.google.pending";

type Connection = { refreshTokenSealed: string; member: OwnerLabel; connectedAt: string };
type Pending = { stateHash: string; verifierSealed: string; member: OwnerLabel; expiresAt: string };

export class CalendarConnectError extends Error {}

export function calendarClientId() {
  return process.env.GOOGLE_CLIENT_ID || process.env.AUTH_GOOGLE_ID || "";
}
export function calendarClientSecret() {
  return process.env.GOOGLE_CLIENT_SECRET || process.env.AUTH_GOOGLE_SECRET || "";
}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** The page Google sends the member back to. Must be listed on the OAuth client. */
export function calendarRedirectUri(origin: string): string {
  return `${origin.replace(/\/$/, "")}/settings/calendar/callback`;
}

async function connection(): Promise<Connection | null> {
  return ((await getSetting(CONNECTION_KEY)) as Connection | undefined) ?? null;
}

/** The refresh token saved from Settings, if any. Server-only; never shown or logged. */
export async function savedCalendarRefreshToken(): Promise<string | null> {
  const c = await connection();
  if (!c) return null;
  try {
    return open(c.refreshTokenSealed);
  } catch {
    return null;
  }
}

export async function calendarConnectionStatus(): Promise<{ connected: boolean; member: OwnerLabel | null; connectedAt: string | null }> {
  const c = await connection();
  return { connected: Boolean(c), member: c?.member ?? null, connectedAt: c?.connectedAt ?? null };
}

/** Step 1: a Google sign-in URL for the calendar scopes, tied to this member by a one-time state. */
export async function startCalendarConnect(member: OwnerLabel, origin: string, now = new Date()): Promise<string> {
  if (!calendarClientId() || !calendarClientSecret()) throw new CalendarConnectError("Google sign-in is not configured");
  const state = randomBytes(24).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const pending: Pending = {
    stateHash: sha(state),
    verifierSealed: seal(verifier),
    member,
    expiresAt: new Date(now.getTime() + STATE_TTL_MS).toISOString(),
  };
  await setSetting(PENDING_KEY, pending);
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    client_id: calendarClientId(),
    redirect_uri: calendarRedirectUri(origin),
    response_type: "code",
    scope: CALENDAR_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent select_account",
    include_granted_scopes: "false",
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

/** Step 2: trade the code for a refresh token and keep it, sealed. */
export async function finishCalendarConnect(input: { member: OwnerLabel; state: string; code: string; origin: string; now?: Date }): Promise<void> {
  const now = input.now ?? new Date();
  const pending = (await getSetting(PENDING_KEY)) as Pending | undefined;
  await deleteSetting(PENDING_KEY);
  if (!pending || pending.stateHash !== sha(input.state) || new Date(pending.expiresAt) < now || pending.member !== input.member) {
    throw new CalendarConnectError("That sign-in link expired. Try Connect Google Calendar again.");
  }
  const res = await outboundFetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code,
      code_verifier: open(pending.verifierSealed),
      redirect_uri: calendarRedirectUri(input.origin),
      client_id: calendarClientId(),
      client_secret: calendarClientSecret(),
    }),
  });
  if (!res.ok) throw new CalendarConnectError(`Google refused the sign-in. ${(await googleTokenError(res)).message}`);
  const token = (await res.json()) as { refresh_token?: string; scope?: string };
  if (!token.refresh_token) throw new CalendarConnectError("Google did not return offline access. Try again.");
  const granted = token.scope?.split(" ") ?? [];
  if (!CALENDAR_SCOPES.every((s) => granted.includes(s))) {
    throw new CalendarConnectError("Calendar access was not fully granted. Tick both calendar boxes on Google's screen.");
  }
  const next: Connection = { refreshTokenSealed: seal(token.refresh_token), member: input.member, connectedAt: now.toISOString() };
  await setSetting(CONNECTION_KEY, next);
}

/** Forgets the saved sign-in (the Railway variable, if set, is used again). */
export async function disconnectCalendar(): Promise<void> {
  await deleteSetting(CONNECTION_KEY);
}
