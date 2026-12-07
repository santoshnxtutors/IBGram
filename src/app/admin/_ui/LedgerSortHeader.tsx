"use client";

import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";

import {
  type MultiSortState,
  type QueryInput,
  buildHref,
  nextMultiSortFor,
  serialiseMultiSort,
} from "./ledger-state";

/**
 * A sortable column header that understands shift-click.
 *
 * It renders a real anchor, so the ordinary click path, middle-click and
 * open-in-new-tab keep working and the page stays usable without JavaScript —
 * the href is the plain "replace the sort" destination. Shift-click is
 * intercepted to ADD the column as a tiebreaker instead, which a static link
 * cannot express.
 *
 * Sort order lives in the URL like every other piece of table state, so a
 * three-column sort is still a link somebody can paste.
 */
export function LedgerSortHeader({
  basePath,
  query,
  sort,
  columnKey,
  header,
}: {
  basePath: string;
  query: QueryInput;
  sort: MultiSortState;
  columnKey: string;
  header: string;
}) {
  const router = useRouter();

  const position = sort.findIndex((entry) => entry.key === columnKey);
  const active = position !== -1;
  const direction = active ? sort[position]!.direction : undefined;

  const hrefFor = (additive: boolean) => {
    const next = nextMultiSortFor(sort, columnKey, { additive });
    // Changing the sort must return to page 1: staying on page 7 of the old
    // order shows a slice of rows that has nothing to do with what was clicked.
    return buildHref(basePath, query, { sort: serialiseMultiSort(next), page: null });
  };

  return (
    <a
      href={hrefFor(false)}
      className="ac-ledger-sort"
      data-active={active ? "1" : undefined}
      title={
        active
          ? `Sorted ${direction === "desc" ? "descending" : "ascending"}. Shift-click to sort by more than one column.`
          : "Click to sort. Shift-click to add this column to the current sort."
      }
      onClick={(event) => {
        // Let the browser handle the modified clicks it owns, so middle-click
        // and ctrl/cmd-click still open a new tab.
        if (event.metaKey || event.ctrlKey || event.button !== 0) return;
        if (!event.shiftKey) return;
        event.preventDefault();
        router.push(hrefFor(true));
      }}
    >
      <span>{header}</span>
      {active && sort.length > 1 && (
        <span className="ac-ledger-sort-rank" aria-hidden>
          {position + 1}
        </span>
      )}
      {active ? (
        direction === "desc" ? (
          <ArrowDown aria-hidden className="ac-ledger-sort-glyph" />
        ) : (
          <ArrowUp aria-hidden className="ac-ledger-sort-glyph" />
        )
      ) : (
        <ChevronsUpDown aria-hidden className="ac-ledger-sort-glyph" />
      )}
    </a>
  );
}
