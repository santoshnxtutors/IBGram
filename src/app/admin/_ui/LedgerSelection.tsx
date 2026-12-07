"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";

import {
  EMPTY_SELECTION,
  type Selection,
  allOnPageSelected,
  isRowSelected,
  selectRange,
  selectionCount,
  toggleRow,
} from "./ledger-state";

/**
 * Row selection for the Ledger.
 *
 * The table itself stays a server component — it reads sort, filters and paging
 * from the URL — so selection, which is ephemeral and never belongs in a
 * shareable link, lives here instead. The provider and the checkboxes are both
 * client components, so React context reaches them even though a server
 * component rendered the tree between them.
 *
 * The important case is `mode: "matching"`. "Select all 4,812 matching" cannot
 * be a list of ids, because only 50 are on the page. It is stored as the filter
 * plus an exclusion list, and the bulk runner re-resolves it against the
 * database. A bulk action that ran against the 50 visible rows while the bar
 * said 4,812 would look like it had worked, which is the worst way to be wrong.
 */

type SelectionContextValue = {
  selection: Selection;
  /** Ids of the rows currently rendered, in display order. */
  pageIds: readonly string[];
  /** Rows matching the current filter across every page. */
  totalMatching: number;
  count: number;
  isSelected: (id: string) => boolean;
  toggle: (id: string, options?: { shiftKey?: boolean }) => void;
  toggleAllOnPage: () => void;
  selectAllMatching: () => void;
  clear: () => void;
};

const SelectionContext = createContext<SelectionContextValue | null>(null);

export function LedgerSelectionProvider({
  pageIds,
  totalMatching,
  children,
}: {
  pageIds: readonly string[];
  totalMatching: number;
  children: React.ReactNode;
}) {
  const [selection, setSelection] = useState<Selection>(EMPTY_SELECTION);
  // The anchor for shift-click ranges. A ref, not state: changing it must not
  // re-render every row.
  const anchorRef = useRef<string | null>(null);

  const toggle = useCallback(
    (id: string, options?: { shiftKey?: boolean }) => {
      setSelection((current) => {
        if (options?.shiftKey && anchorRef.current) {
          return selectRange(current, pageIds, anchorRef.current, id);
        }
        anchorRef.current = id;
        return toggleRow(current, id);
      });
    },
    [pageIds],
  );

  const toggleAllOnPage = useCallback(() => {
    setSelection((current) => {
      if (allOnPageSelected(current, pageIds)) {
        // Clearing the page while in "all matching" mode must exclude these
        // rows, not drop back to an empty id list — that would silently
        // re-include the thousands of rows the user had just excluded.
        if (current.mode === "matching") {
          return { ...current, excluded: [...new Set([...current.excluded, ...pageIds])] };
        }
        const remaining =
          current.mode === "ids" ? current.ids.filter((id) => !pageIds.includes(id)) : [];
        return remaining.length === 0 ? EMPTY_SELECTION : { mode: "ids", ids: remaining };
      }
      if (current.mode === "matching") {
        return { ...current, excluded: current.excluded.filter((id) => !pageIds.includes(id)) };
      }
      const existing = current.mode === "ids" ? current.ids : [];
      return { mode: "ids", ids: [...new Set([...existing, ...pageIds])] };
    });
  }, [pageIds]);

  const selectAllMatching = useCallback(() => {
    setSelection({ mode: "matching", excluded: [], estimated: totalMatching });
  }, [totalMatching]);

  const clear = useCallback(() => {
    anchorRef.current = null;
    setSelection(EMPTY_SELECTION);
  }, []);

  const value = useMemo<SelectionContextValue>(
    () => ({
      selection,
      pageIds,
      totalMatching,
      count: selectionCount(selection, totalMatching),
      isSelected: (id: string) => isRowSelected(selection, id),
      toggle,
      toggleAllOnPage,
      selectAllMatching,
      clear,
    }),
    [selection, pageIds, totalMatching, toggle, toggleAllOnPage, selectAllMatching, clear],
  );

  return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>;
}

/**
 * Returns null outside a provider rather than throwing, so a Ledger rendered
 * without selection still works — the checkbox simply renders nothing.
 */
export function useLedgerSelection(): SelectionContextValue | null {
  return useContext(SelectionContext);
}

export function RowCheckbox({ id, label }: { id: string; label: string }) {
  const selection = useLedgerSelection();
  if (!selection) return null;
  const checked = selection.isSelected(id);
  return (
    <input
      type="checkbox"
      checked={checked}
      aria-label={`Select ${label}`}
      className="ac-ledger-check"
      onChange={() => undefined}
      onClick={(event) => {
        // Shift-click selects a range; the click must not also toggle the row
        // a second time, and must not follow the row's link.
        event.stopPropagation();
        selection.toggle(id, { shiftKey: event.shiftKey });
      }}
    />
  );
}

export function HeaderCheckbox() {
  const selection = useLedgerSelection();
  if (!selection) return null;
  const all = allOnPageSelected(selection.selection, selection.pageIds);
  const some = selection.count > 0 && !all;
  return (
    <input
      type="checkbox"
      checked={all}
      // Indeterminate cannot be set from JSX; a ref callback is the only way.
      ref={(node) => {
        if (node) node.indeterminate = some;
      }}
      aria-label={all ? "Clear selection on this page" : "Select every row on this page"}
      className="ac-ledger-check"
      onChange={selection.toggleAllOnPage}
    />
  );
}

/**
 * The strip offering "select all N matching" once a whole page is selected.
 *
 * Shown only when there is more to select than the page holds, because
 * otherwise it offers the user something they already have.
 */
export function SelectAllMatchingBar() {
  const selection = useLedgerSelection();
  if (!selection) return null;
  const { selection: state, pageIds, totalMatching, count } = selection;

  const pageFullySelected = allOnPageSelected(state, pageIds);
  if (!pageFullySelected || totalMatching <= pageIds.length) return null;

  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-center gap-2 px-3 py-2 text-center"
      style={{
        background: "var(--ac-surface-2)",
        borderBottom: "1px solid var(--ac-line)",
        fontSize: "var(--ac-text-xs)",
        color: "var(--ac-ink-2)",
      }}
    >
      {state.mode === "matching" ? (
        <>
          <span>
            All <strong>{count.toLocaleString("en-IN")}</strong> rows matching this filter are
            selected.
          </span>
          <button type="button" onClick={selection.clear} style={linkButton}>
            Clear selection
          </button>
        </>
      ) : (
        <>
          <span>
            All <strong>{pageIds.length}</strong> rows on this page are selected.
          </span>
          <button type="button" onClick={selection.selectAllMatching} style={linkButton}>
            Select all {totalMatching.toLocaleString("en-IN")} matching this filter
          </button>
        </>
      )}
    </div>
  );
}

const linkButton: React.CSSProperties = {
  color: "var(--ac-navy-500)",
  fontWeight: 600,
  textDecoration: "underline",
};
