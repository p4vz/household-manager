"use client";

import { useState, useTransition } from "react";

export type CalendarConnectView = {
  /** A sign-in saved from this page. */
  connected: boolean;
  connectedBy: string | null;
  connectedAt: string | null;
  /** GOOGLE_REFRESH_TOKEN or a service account is set on the server. */
  envConfigured: boolean;
  lastSyncAt: string | null;
  ok: boolean;
  message: string | null;
  needsReconnect: boolean;
};

type Actions = {
  connect: (input: Record<string, never>) => Promise<{ url: string | null; error: string | null }>;
  syncNow: (input: Record<string, never>) => Promise<{ ok: boolean; message: string | null }>;
  disconnect: (input: Record<string, never>) => Promise<void>;
};

/** Settings → Google Calendar: the sign-in that keeps the family calendar in sync. */
export function CalendarConnectSettings({ view, justConnected, actions }: { view: CalendarConnectView; justConnected: boolean; actions: Actions }) {
  const [pending, start] = useTransition();
  const [note, setNote] = useState<string | null>(justConnected ? "Google Calendar connected. Syncing now." : null);
  const working = view.lastSyncAt && view.ok;
  const connectLabel = view.connected || view.envConfigured ? "Reconnect Google Calendar" : "Connect Google Calendar";

  return (
    <div className="space-y-3 text-sm">
      <p className="opacity-80">
        The kitchen screen and the Calendar tab copy the family calendar from Google and add events to it. Sign in with the
        Google account that can edit the family calendar. If Google ever ends the sign-in, sync stops until someone connects
        again here.
      </p>
      {view.needsReconnect ? (
        <p className="rounded-lg border border-red-500/50 bg-red-500/10 p-3 text-red-900">
          Google ended the calendar sign-in, so the calendar isn&apos;t syncing. Tap {connectLabel} below.
        </p>
      ) : null}
      <div className="space-y-1">
        <div>
          {view.connected
            ? `Connected${view.connectedBy ? ` by ${view.connectedBy}` : ""}${view.connectedAt ? ` on ${view.connectedAt.slice(0, 10)}` : ""}.`
            : view.envConfigured
              ? "Using the sign-in set on the server (Railway)."
              : "Not connected."}
        </div>
        {view.lastSyncAt ? (
          <div className={working ? "opacity-70" : "text-red-700"}>
            Last sync {new Date(view.lastSyncAt).toLocaleString()}: {view.ok ? "OK" : (view.message ?? "failed")}
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={pending}
          className="rounded-lg bg-foreground px-4 py-2 text-background disabled:opacity-50"
          onClick={() =>
            start(async () => {
              const res = await actions.connect({});
              if (res.url) window.location.assign(res.url);
              else setNote(res.error);
            })
          }
        >
          {connectLabel}
        </button>
        {view.connected || view.envConfigured ? (
          <button
            type="button"
            disabled={pending}
            className="rounded-lg border px-4 py-2 disabled:opacity-50"
            onClick={() =>
              start(async () => {
                setNote("Syncing…");
                const r = await actions.syncNow({});
                setNote(r.ok ? "Synced." : (r.message ?? "Sync failed"));
              })
            }
          >
            Sync now
          </button>
        ) : null}
        {view.connected ? (
          <button type="button" disabled={pending} className="underline disabled:opacity-50" onClick={() => start(() => actions.disconnect({}))}>
            Disconnect
          </button>
        ) : null}
      </div>
      {note ? <p role="status" className="opacity-80">{note}</p> : null}
    </div>
  );
}
