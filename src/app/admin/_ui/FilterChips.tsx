"use client";

import { X } from "lucide-react";

import {
  FILTER_PARAM,
  type FilterClause,
  type FilterField,
  describeFilters,
  serialiseFilters,
} from "./ledger-filters";
import { type QueryInput, buildHref } from "./ledger-state";

/**
 * The applied-filter row that sits under the toolbar.
 *
 * Every chip is a plain anchor to the same list minus that one clause, so
 * removing a filter works without JavaScript, survives a middle-click into a
 * new tab, and needs no client state at all — the chips are a rendering of the
 * URL, nothing more. `describeFilters` writes the text, so a chip reads exactly
 * the way the bulk-action preview and the export record read.
 */
export function FilterChips({
  clauses: applied,
  fields,
  basePath,
  query,
  className,
}: {
  /** Applied clauses, already parsed and validated server-side. */
  clauses: readonly FilterClause[];
  /** The fields this viewer may use — `heldFields(...)`, as the sheet gets. */
  fields: readonly FilterField[];
  basePath: string;
  query: QueryInput;
  className?: string;
}) {
  // A chip only for a field the viewer was handed: a clause on a money field
  // they do not hold is dropped by the server, so it has no chip either.
  const known = new Set(fields.map((field) => field.key));
  const clauses = applied.filter((clause) => known.has(clause.key));
  if (clauses.length === 0) return null;

  const described = describeFilters(clauses, fields);

  // Dropping a filter widens the result set, so page 7 of the old set is a
  // meaningless place to land.
  const hrefWithout = (index: number) =>
    buildHref(basePath, query, {
      [FILTER_PARAM]: serialiseFilters(clauses.filter((_, position) => position !== index)),
      page: null,
    });

  return (
    <div
      className={`flex flex-wrap items-center gap-1.5 border-b px-3 py-2 ${className ?? ""}`}
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
    >
      <span className="ac-section">Filtered by</span>

      {clauses.map((clause, index) => (
        <span
          key={`${clause.key}-${clause.op}-${index}`}
          className="inline-flex items-center gap-1 rounded-[var(--ac-radius-sm)] border py-0.5 pl-2 pr-1"
          style={{
            borderColor: "var(--ac-line-strong)",
            background: "var(--ac-surface)",
            color: "var(--ac-ink-2)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          <span>{described[index]}</span>
          <a
            href={hrefWithout(index)}
            aria-label={`Remove filter: ${described[index]}`}
            title="Remove this filter"
            className="inline-flex items-center rounded-[var(--ac-radius-sm)] p-0.5"
            style={{ color: "var(--ac-ink-3)" }}
          >
            <X aria-hidden style={{ width: 12, height: 12 }} />
          </a>
        </span>
      ))}

      {clauses.length > 1 && (
        <a
          href={buildHref(basePath, query, { [FILTER_PARAM]: null, page: null })}
          className="px-1 font-semibold underline"
          style={{ color: "var(--ac-navy-700)", fontSize: "var(--ac-text-xs)" }}
        >
          Clear all
        </a>
      )}
    </div>
  );
}
