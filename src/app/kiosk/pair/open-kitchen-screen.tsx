"use client";

import { useEffect } from "react";

/** Opens the kitchen screen from our own origin, so the browser sends every kiosk cookie (after a Google sign-in or an app launch). */
export function OpenKitchenScreen({ to = "/kiosk" }: { to?: "/kiosk" | "/kiosk?reopened=1" }) {
  useEffect(() => {
    window.location.replace(to);
  }, [to]);
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <a href={to} className="rounded-xl border px-6 py-4 text-xl">
        Opening the kitchen screen…
      </a>
    </main>
  );
}
