"use client";

/**
 * A sticky row of chips that jump to the sections of a long page
 * (docs/designstudent.md §7: Classes and Tutors).
 *
 * They are plain anchor links, so every section stays on the one page, no
 * state decides what is shown, and every test that finds a section by its
 * heading still finds it. The only script is the highlight: an
 * IntersectionObserver marks the chip whose section is in view.
 *
 * Sticky under the 52px mobile top bar, and at the top on desktop where there
 * is no bar.
 */
import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";

export type JumpLink = {
  id: string;
  label: string;
  /** A count beside the label — "Homework 2". */
  count?: number;
  /** The count is something waiting on the student (orange dot). */
  attention?: boolean;
};

export function JumpBar({ links, className }: { links: JumpLink[]; className?: string }) {
  const [current, setCurrent] = useState<string | null>(links[0]?.id ?? null);
  // Callers pass a fresh array each render; the observer only cares about the ids.
  const ids = links.map((link) => link.id).join("|");

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const order = ids.split("|");
    const sections = order
      .map((id) => document.getElementById(id))
      .filter((node): node is HTMLElement => node !== null);
    if (!sections.length) return;

    const visible = new Map<string, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) visible.set(entry.target.id, entry.isIntersecting ? entry.intersectionRatio : 0);
        // The first section (in page order) that is showing wins.
        const first = order.find((id) => (visible.get(id) ?? 0) > 0);
        if (first) setCurrent(first);
      },
      { rootMargin: "-120px 0px -45% 0px", threshold: [0, 0.01, 0.25] },
    );
    for (const section of sections) observer.observe(section);
    return () => observer.disconnect();
  }, [ids]);

  if (links.length < 2) return null;

  return (
    <nav
      aria-label="On this page"
      className={cn(
        "sticky top-[var(--ac-bar-h)] z-20 -mx-4 border-b px-4 py-2.5 backdrop-blur md:top-0 md:-mx-8 md:px-8",
        className,
      )}
      style={{ borderColor: "var(--ac-line)", background: "color-mix(in srgb, var(--ac-canvas) 88%, transparent)" }}
    >
      <ul className="st-scroll-x flex gap-2">
        {links.map((link) => {
          const active = current === link.id;
          return (
            <li key={link.id} className="shrink-0">
              <a
                href={`#${link.id}`}
                aria-current={active ? "location" : undefined}
                className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border px-4 text-[length:var(--ac-text-sm)] font-semibold transition-colors"
                style={
                  active
                    ? { background: "var(--st-hero)", borderColor: "var(--st-hero)", color: "var(--st-hero-ink)" }
                    : { background: "var(--ac-surface)", borderColor: "var(--ac-line)", color: "var(--ac-ink-2)" }
                }
              >
                {link.attention && (
                  <span aria-hidden className="size-2 rounded-full" style={{ background: "var(--st-go)" }} />
                )}
                {link.label}
                {typeof link.count === "number" && link.count > 0 && (
                  <span
                    className="ac-num grid h-6 min-w-6 place-items-center rounded-full px-1.5 text-[length:var(--ac-text-xs)] font-bold"
                    style={
                      active
                        ? { background: "rgba(255,255,255,0.18)", color: "var(--st-hero-ink)" }
                        : { background: "var(--ac-surface-2)", color: "var(--ac-navy-700)" }
                    }
                  >
                    {link.count}
                  </span>
                )}
                {/* The dot is the glance; this is what a screen reader hears. */}
                {link.attention && <span className="sr-only"> (needs you)</span>}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
