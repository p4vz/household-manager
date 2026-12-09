"use client";

import { useState, type ReactNode } from "react";

/** Right side of the kiosk: Chores / Shopping / Returns / Upkeep as big tabs, each with a count of open items.
 * When the panel is too narrow for all four, the tab row scrolls sideways. */
export function HubTabs({ tabs }: { tabs: { key: string; label: string; badge?: number; alert?: boolean; /** Stay mounted (hidden) when another tab is open, e.g. lyrics following a song. */ keep?: boolean; content: ReactNode }[] }) {
  const [active, setActive] = useState(tabs[0]?.key);
  const current = tabs.find((t) => t.key === active) ?? tabs[0];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-2 flex gap-2 overflow-x-auto overscroll-x-contain [scrollbar-width:none]" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={t.key === current?.key}
            onClick={() => setActive(t.key)}
            className={`min-h-12 flex-[1_0_auto] whitespace-nowrap rounded-xl px-3 text-base font-semibold xl:text-lg ${
              t.key === current?.key ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900" : "bg-white dark:bg-slate-800"
            }`}
          >
            {t.label}
            {t.badge ? (
              <span className={`ml-1.5 rounded-full px-2 py-0.5 text-sm ${t.alert ? "bg-red-600 text-white" : "bg-slate-300 text-slate-900"}`}>{t.badge}</span>
            ) : null}
          </button>
        ))}
      </div>
      {tabs.map((t) =>
        t.key === current?.key || t.keep ? (
          <div key={t.key} className="min-h-0 flex-1" hidden={t.key !== current?.key}>
            {t.content}
          </div>
        ) : null,
      )}
    </div>
  );
}
