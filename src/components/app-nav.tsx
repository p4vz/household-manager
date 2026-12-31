"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { activeTabFor } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

/** How long a tapped section may take before the browser loads it itself. */
export const NAV_FALLBACK_MS = 5_000;

/**
 * Main app navigation; the current section is highlighted.
 *
 * A tap answers at once: the tapped section lights up and a bar runs at the
 * top until its page is there. Next.js alone shows nothing while a page
 * loads, and it holds the new page back until any action still running (a
 * photo being read, a sync) is done, or for good when the phone's connection
 * went dead in the background. So after NAV_FALLBACK_MS the browser opens
 * the page itself, which none of those can block.
 */
export function AppNav({ items, className }: { items: readonly { href: string; label: string }[]; className?: string }) {
  const pathname = usePathname();
  const [tapped, setTapped] = useState<{ href: string; from: string } | null>(null);
  // Arrived (or went elsewhere): forget the tap, so coming back here later doesn't replay it.
  if (tapped && tapped.from !== pathname) setTapped(null);
  const going = tapped && tapped.from === pathname ? tapped.href : null;
  const active = going ?? activeTabFor(pathname, items.map((i) => i.href).filter((h) => h !== "/")) ?? (pathname === "/" ? "/" : null);
  const nav = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!going) return;
    const t = setTimeout(() => window.location.assign(going), NAV_FALLBACK_MS);
    return () => clearTimeout(t);
  }, [going, tapped]);

  // Back to a page the browser kept in memory: the tap that left it is over.
  useEffect(() => {
    const shown = (e: PageTransitionEvent) => {
      if (e.persisted) setTapped(null);
    };
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, []);

  // Keep the current section in sight in the sideways-scrolling phone menu.
  useEffect(() => {
    const strip = nav.current;
    const el = strip?.querySelector<HTMLElement>("[aria-current]");
    if (!strip || !el || strip.clientWidth === 0) return;
    strip.scrollTo({ left: el.offsetLeft - (strip.clientWidth - el.offsetWidth) / 2 });
  }, [active]);

  return (
    <nav ref={nav} aria-label="Main" aria-busy={going !== null} className={cn("relative overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden", className)}>
      <ul className="flex min-w-max items-center gap-1">
        {items.map((m) => {
          const on = m.href === active;
          return (
            <li key={m.href}>
              <Link
                href={m.href}
                aria-current={on ? "page" : undefined}
                onNavigate={() => setTapped(m.href === pathname ? null : { href: m.href, from: pathname })}
                className={cn(
                  "block whitespace-nowrap rounded-full px-3 py-1.5 xl:px-2.5 2xl:px-3 transition-colors",
                  on ? "bg-foreground font-medium text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {m.label}
              </Link>
            </li>
          );
        })}
      </ul>
      {going ? (
        <div role="progressbar" aria-label="Opening" className="fixed inset-x-0 top-0 z-50 h-1 overflow-hidden bg-teal-600/20">
          <div className="hm-nav-bar h-full w-1/3 bg-teal-600" />
        </div>
      ) : null}
    </nav>
  );
}
