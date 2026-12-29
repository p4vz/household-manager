import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { isAllowedEmail, parseAllowlist } from "@/core/auth/allowlist";
import { db } from "@/core/db/client";
import { coreKioskDevices } from "@/core/db/core-schema";
import { deleteSetting, getSetting, setSetting } from "@/core/settings/store";
import { pairDeviceForMember, setKioskCookies } from "./devices";

/**
 * The kitchen screen's Google account: one address a member sets in Settings
 * (the wall phone runs on it). It is NOT a household member. Signing in with
 * it never creates a session: the Auth.js signIn callback pairs that browser
 * as a kitchen screen instead, so it gets exactly what a screen paired by
 * code gets, and nothing else in the app has to know about it.
 * See docs/SECURITY.md ("Kitchen kiosk").
 */
const KEY = "kiosk.account";

/** `created_by` of screens paired this way; shown in Settings as "Paired by ...". */
export const KIOSK_ACCOUNT_LABEL = "the kitchen Google account";

/**
 * Where a kitchen sign-in lands. Not /kiosk itself: the device cookie is
 * SameSite=Strict, so it doesn't ride on the redirect coming from Google.
 * This page then opens /kiosk from our own origin.
 */
export const KIOSK_OPENING_URL = "/kiosk/pair?opening=1";

export class KioskAccountError extends Error {}

export async function getKioskAccount(): Promise<string | null> {
  const saved = await getSetting(KEY);
  return typeof saved === "string" && saved ? saved : null;
}

/** Member-only (called from an authedAction). A different address unpairs the screens the old one opened. */
export async function setKioskAccount(raw: string): Promise<void> {
  const email = raw.trim().toLowerCase();
  if (isAllowedEmail(email, parseAllowlist(process.env.ALLOWED_EMAILS))) {
    throw new KioskAccountError("That is a household member's account. Use a separate Google account for the kitchen screen.");
  }
  const before = await getKioskAccount();
  await setSetting(KEY, email);
  if (before && before !== email) await unpairAccountScreens();
}

/** Member-only. Also unpairs every screen that signed in with it. */
export async function removeKioskAccount(): Promise<void> {
  await deleteSetting(KEY);
  await unpairAccountScreens();
}

async function unpairAccountScreens(now = new Date()) {
  await db()
    .update(coreKioskDevices)
    .set({ revokedAt: now, adultUntil: null })
    .where(and(eq(coreKioskDevices.createdBy, KIOSK_ACCOUNT_LABEL), isNull(coreKioskDevices.revokedAt)));
}

/**
 * Called by the signIn callback for a Google-verified address that is not a
 * member. Pairs this browser and returns true if it is the kitchen account.
 */
export async function pairIfKioskAccount(email: unknown): Promise<boolean> {
  const account = await getKioskAccount();
  if (!account || !isAllowedEmail(email, [account])) return false;
  await setKioskCookies(await pairDeviceForMember(KIOSK_ACCOUNT_LABEL, "Kitchen screen"));
  return true;
}
