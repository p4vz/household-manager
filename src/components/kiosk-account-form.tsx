"use client";

import { useState, useTransition } from "react";

type Result = { error: string | null };

/** Settings: the Google account the kitchen phone runs on. */
export function KioskAccountForm({
  account,
  save,
  remove,
}: {
  account: string | null;
  save: (input: { email: string }) => Promise<Result>;
  remove: () => Promise<Result>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<Result>) =>
    start(async () => {
      setError(null);
      try {
        setError((await fn()).error);
      } catch {
        setError("That didn't save. Try again.");
      }
    });

  return (
    <div className="space-y-2">
      {account ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm">
          <span className="min-w-0 flex-1 break-all font-medium">{account}</span>
          <button type="button" disabled={pending} onClick={() => run(remove)} className="underline disabled:opacity-50">
            {pending ? "Removing…" : "Remove"}
          </button>
        </div>
      ) : (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const email = String(new FormData(e.currentTarget).get("email") ?? "");
            run(() => save({ email }));
          }}
        >
          <label className="grid min-w-0 flex-1 basis-60 gap-1 text-sm">
            Google account address
            <input name="email" type="email" required maxLength={200} autoComplete="off" className="min-h-12 w-full rounded-lg border px-3" />
          </label>
          <button type="submit" disabled={pending} className="min-h-12 rounded-lg bg-foreground px-4 text-background disabled:opacity-50">
            {pending ? "Saving…" : "Save"}
          </button>
        </form>
      )}
      {error ? <p className="text-sm font-medium text-red-600">{error}</p> : null}
    </div>
  );
}
