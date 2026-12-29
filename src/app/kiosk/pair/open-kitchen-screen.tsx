"use client";

import { useEffect } from "react";

/** After a sign-in with the kitchen Google account: opens the kitchen screen from our own origin (see page.tsx). */
export function OpenKitchenScreen() {
  useEffect(() => {
    window.location.replace("/kiosk");
  }, []);
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <a href="/kiosk" className="rounded-xl border px-6 py-4 text-xl">
        Opening the kitchen screen…
      </a>
    </main>
  );
}
