"use client";

import { useState } from "react";

import { EmptyInvite, Panel, studentButton } from "@/components/student";

export type ResourceRow = {
  id: string;
  title: string;
  subject: string | null;
  kind: string;
  url: string | null;
};

/** Rows whose title or subject contains the query, case-insensitive. */
export function filterResources<T extends Pick<ResourceRow, "title" | "subject">>(rows: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((row) => row.title.toLowerCase().includes(q) || (row.subject ?? "").toLowerCase().includes(q));
}

/**
 * The resources the page already loaded, grouped by subject and searchable.
 * Filtering is client-side over those rows; there is no second query.
 */
export function ResourcesList({ rows }: { rows: ResourceRow[] }) {
  const [query, setQuery] = useState("");
  const shown = filterResources(rows, query);

  const bySubject = new Map<string, ResourceRow[]>();
  for (const row of shown) {
    const key = row.subject?.trim() || "For you";
    const held = bySubject.get(key);
    if (held) held.push(row);
    else bySubject.set(key, [row]);
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <label className="flex max-w-md flex-col gap-1.5">
        <span className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
          Search resources
        </span>
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Title or subject"
          maxLength={100}
          className="min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-3.5"
          style={{ borderColor: "var(--st-line-input)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
        />
      </label>

      {bySubject.size === 0 ? (
        <EmptyInvite
          title="Nothing matches"
          action={
            <button type="button" onClick={() => setQuery("")} {...studentButton("ghost")}>
              Clear search
            </button>
          }
        >
          No resource has &ldquo;{query.trim()}&rdquo; in its title or subject.
        </EmptyInvite>
      ) : (
        <div className="grid min-w-0 gap-4 lg:grid-cols-2">
          {[...bySubject.entries()].map(([subject, group]) => (
            <Panel key={subject} className="px-4 pt-4 sm:px-5">
              <h3 className="flex items-baseline gap-2 font-semibold" style={{ color: "var(--ac-ink)" }}>
                <span className="min-w-0 break-words">{subject}</span>
                <span className="ac-num text-[length:var(--ac-text-sm)] font-medium" style={{ color: "var(--ac-ink-3)" }}>
                  {group.length}
                </span>
              </h3>
              <ul className="mt-1 divide-y divide-[var(--ac-line)]">
                {group.map((row) => (
                  <li key={row.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                    <span className="min-w-0 flex-1 break-words" style={{ color: "var(--ac-ink)" }}>
                      {row.title}
                    </span>
                    {row.url ? (
                      <a href={row.url} target="_blank" rel="noopener noreferrer" {...studentButton("quiet", "shrink-0")}>
                        {row.kind === "link" ? "Open" : "Download"}
                      </a>
                    ) : (
                      // A file whose asset row has gone keeps its name and loses its link:
                      // a "Download" that 404s the night before a test is worse than saying so.
                      <span
                        className="inline-flex min-h-11 shrink-0 items-center text-[length:var(--ac-text-sm)]"
                        style={{ color: "var(--ac-ink-3)" }}
                      >
                        No longer available
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </Panel>
          ))}
        </div>
      )}
    </div>
  );
}
