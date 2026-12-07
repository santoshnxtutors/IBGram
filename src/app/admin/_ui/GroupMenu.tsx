"use client";

import Link from "next/link";
import { Rows3 } from "lucide-react";

import { GROUP_PARAM, type QueryInput, buildHref } from "./ledger-state";

/**
 * "Group by" for the ledger toolbar.
 *
 * Every option is a plain `<Link>`, because grouping is URL state like the
 * filter and the sort: a grouped table has to be a pasteable link, has to work
 * with JavaScript off, and has to survive a reload. A `<select>` with an
 * onChange would have needed client state that duplicates the URL and then
 * drifts from it.
 *
 * A native `<details>` supplies the open/closed behaviour — keyboard
 * accessible, closes on Escape, and needs no state of its own.
 */
export function GroupMenu({
  options,
  current,
  basePath,
  query,
}: {
  /** Columns the surface allows grouping by, in menu order. */
  options: ReadonlyArray<{ key: string; label: string }>;
  current: string | null;
  basePath: string;
  query: QueryInput;
}) {
  if (options.length === 0) return null;
  const active = options.find((option) => option.key === current) ?? null;

  // Changing the grouping returns to page 1: staying on page 7 of the previous
  // order would show a slice of rows unrelated to the bands now on screen.
  const hrefFor = (key: string | null) =>
    buildHref(basePath, query, { [GROUP_PARAM]: key, page: null });

  return (
    <details className="relative">
      <summary
        className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 py-1.5 font-semibold"
        style={{
          borderColor: active ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
          background: "var(--ac-surface)",
          color: "var(--ac-ink-2)",
          fontSize: "var(--ac-text-xs)",
        }}
      >
        <Rows3 aria-hidden style={{ width: 13, height: 13 }} />
        <span>{active ? `Grouped by ${active.label}` : "Group"}</span>
      </summary>

      <div
        // Opens downward: the toolbar sits at the top of the Ledger, which is
        // `overflow: hidden` for its rounded corners, so an upward menu is
        // clipped away entirely.
        className="absolute right-0 top-full z-40 mt-1 w-56 overflow-auto rounded-[var(--ac-radius-sm)] border py-1"
        style={{
          background: "var(--ac-surface)",
          borderColor: "var(--ac-line-strong)",
          boxShadow: "var(--ac-shadow-overlay)",
        }}
      >
        <Link
          href={hrefFor(null)}
          className="block px-3 py-2"
          style={{
            fontSize: "var(--ac-text-sm)",
            color: current ? "var(--ac-ink)" : "var(--ac-ink-3)",
            fontWeight: current ? 400 : 700,
          }}
        >
          No grouping
        </Link>
        {options.map((option) => (
          <Link
            key={option.key}
            href={hrefFor(option.key)}
            className="block px-3 py-2"
            style={{
              fontSize: "var(--ac-text-sm)",
              color: "var(--ac-ink)",
              fontWeight: option.key === current ? 700 : 400,
              background: option.key === current ? "var(--ac-surface-2)" : undefined,
            }}
          >
            {option.label}
          </Link>
        ))}
      </div>
    </details>
  );
}
