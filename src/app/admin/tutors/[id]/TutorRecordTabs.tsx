"use client";

import { useState, type MouseEvent, type ReactNode } from "react";

/**
 * The record's section switcher.
 *
 * Three things it has to be at once, which is why it is not just `useState`:
 *
 *   - **Linkable.** The open section is `?tab=` in the URL, so a colleague can
 *     be sent straight to the verification documents. A tab held only in
 *     component state is a tab nobody can share.
 *   - **Instant.** Every panel is already rendered — `loadTutor360` fetched all
 *     fifteen sections in one fan-out — so switching is a visibility change,
 *     not a round trip. A `router.push` here would re-request the whole record
 *     to show markup the browser is already holding.
 *   - **Usable without JavaScript.** Each tab is a real link to the same page
 *     with a different `?tab=`, so with scripting off the server renders the
 *     chosen panel open.
 *
 * `active` arrives as a prop, validated on the server against the known keys.
 * Seeding state from the URL in the browser instead would be the hydration bug
 * this codebase has already shipped twice.
 */

export type TutorRecordTab = {
  key: string;
  label: string;
  href: string;
  /** A count beside the label. Null hides it; 0 is shown, because 0 is a fact. */
  badge?: number | null;
  /** Draws the attention dot — used when that section failed to load. */
  alert?: boolean;
};

export function TutorRecordTabs({
  tabs,
  active,
  panels,
}: {
  tabs: TutorRecordTab[];
  active: string;
  /** One rendered panel per tab key. */
  panels: Record<string, ReactNode>;
}) {
  const [current, setCurrent] = useState(active);

  function select(event: MouseEvent<HTMLAnchorElement>, tab: TutorRecordTab) {
    // Let the browser do its own thing for a new-tab or modified click.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    setCurrent(tab.key);
    // replaceState, not pushState: a tab is a view of one record, not a step
    // in a journey, so Back should leave the record rather than walk the tabs.
    window.history.replaceState(null, "", tab.href);
  }

  return (
    <div>
      <nav
        aria-label="Record sections"
        className="ac-scroll -mx-1 mb-4 flex gap-1 overflow-x-auto px-1 pb-1"
        style={{ borderBottom: "1px solid var(--ac-line)" }}
      >
        {tabs.map((tab) => {
          const isCurrent = tab.key === current;
          return (
            <a
              key={tab.key}
              href={tab.href}
              onClick={(event) => select(event, tab)}
              aria-current={isCurrent ? "page" : undefined}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-t-[var(--ac-radius-sm)] px-3 py-2 font-semibold transition-colors"
              style={{
                fontSize: "var(--ac-text-xs)",
                color: isCurrent ? "var(--ac-navy-700)" : "var(--ac-ink-2)",
                background: isCurrent ? "var(--ac-navy-50)" : "transparent",
                boxShadow: isCurrent ? "inset 0 -2px 0 0 var(--ac-navy-500)" : "none",
              }}
            >
              {tab.label}
              {tab.badge != null && (
                <span
                  className="ac-num rounded-full px-1.5"
                  style={{
                    fontSize: "var(--ac-text-micro)",
                    background: isCurrent ? "var(--ac-surface)" : "var(--ac-surface-2)",
                    color: "var(--ac-ink-3)",
                  }}
                >
                  {tab.badge}
                </span>
              )}
              {tab.alert && (
                <span
                  className="size-[6px] shrink-0 rounded-full"
                  style={{ background: "var(--ac-danger)" }}
                  aria-label="this section could not be loaded"
                  role="img"
                />
              )}
            </a>
          );
        })}
      </nav>

      {tabs.map((tab) => (
        <section
          key={tab.key}
          aria-label={tab.label}
          hidden={tab.key !== current}
        >
          {/*
            Object.hasOwn, not panels[tab.key]: the key reaches here from a
            search param, and a plain read of "__proto__" returns
            Object.prototype — which React then tries to render.
          */}
          {Object.hasOwn(panels, tab.key) ? panels[tab.key] : null}
        </section>
      ))}
    </div>
  );
}
