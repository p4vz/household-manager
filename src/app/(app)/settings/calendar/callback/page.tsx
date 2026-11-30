import Link from "next/link";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { requireUserOrRedirect } from "@/core/auth/guard";
import { appOrigin } from "@/core/auth/origin";
import { CalendarConnectError, finishCalendarConnect, syncGoogleCalendars } from "@/modules/calendar/api";

/**
 * Google sends the member back here after "Connect Google Calendar". The
 * one-time state (bound to this member) and the PKCE verifier are checked in
 * finishCalendarConnect; a sync then runs in the background.
 */
export default async function CalendarCallbackPage({ searchParams }: PageProps<"/settings/calendar/callback">) {
  const user = await requireUserOrRedirect();
  const raw = await searchParams;
  const one = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string) : "");

  let error: string | null = null;
  if (one("error")) {
    error = one("error") === "access_denied" ? "Google sign-in was cancelled. Nothing was connected." : "Google sign-in did not finish. Nothing was connected.";
  } else if (!one("code") || !one("state")) {
    error = "This link is missing its sign-in details. Start again from Settings.";
  } else {
    try {
      await finishCalendarConnect({ member: user.owner, state: one("state"), code: one("code"), origin: await appOrigin() });
    } catch (err) {
      error = err instanceof CalendarConnectError ? err.message : "Could not connect Google Calendar. Try again.";
    }
  }
  if (!error) {
    after(() => syncGoogleCalendars({ force: true }).then(() => undefined, () => undefined));
    redirect("/settings?calendar=connected#google-calendar");
  }
  return (
    <section className="max-w-xl space-y-3 rounded-xl border p-6">
      <h1 className="text-xl font-semibold">Google Calendar not connected</h1>
      <p className="text-sm opacity-80">{error}</p>
      <Link href="/settings#google-calendar" className="underline">
        Back to Settings
      </Link>
    </section>
  );
}
