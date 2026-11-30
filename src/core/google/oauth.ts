/**
 * Shared rules for the app's Google sign-ins (calendar, Gmail for returns,
 * Drive backups, the Photos picker). They all use the same OAuth client, so
 * for one Google account they share one grant at Google.
 *
 * Never call https://oauth2.googleapis.com/revoke. Revoking any one token
 * ends the account's whole grant to this client, which silently kills every
 * other saved refresh token for that account too (2026-11-29: picking
 * slideshow photos revoked its short-lived token and took calendar sync down
 * with "invalid_grant"). To let go of a connection, forget the token. A
 * member who wants Google's side cleared too can remove the app at
 * https://myaccount.google.com/permissions (which ends all of them).
 */

export type GoogleTokenError = {
  /** Google's error code, e.g. "invalid_grant", "invalid_client". */
  code: string | null;
  /** True when the saved sign-in is dead and only connecting again fixes it. */
  needsReconnect: boolean;
  /** Safe to show and log: Google's code and description, never the request. */
  message: string;
};

/**
 * Reads a failed token response. Google's body is
 * `{ "error": "...", "error_description": "..." }` and holds no secrets.
 */
export async function googleTokenError(res: Response): Promise<GoogleTokenError> {
  let code: string | null = null;
  let description: string | null = null;
  try {
    const body = (await res.json()) as { error?: unknown; error_description?: unknown };
    if (typeof body.error === "string") code = body.error.slice(0, 60);
    if (typeof body.error_description === "string") description = body.error_description.slice(0, 160);
  } catch {
    // Not JSON: keep the status only.
  }
  const detail = [code, description].filter(Boolean).join(": ");
  const needsReconnect = code === "invalid_grant" || code === "unauthorized_client";
  return {
    code,
    needsReconnect,
    message: `Google token request failed (HTTP ${res.status}${detail ? `, ${detail}` : ""})`,
  };
}
