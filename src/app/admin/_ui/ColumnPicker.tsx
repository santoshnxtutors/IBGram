"use client";

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Columns3, X } from "lucide-react";

import { buildHref, type QueryInput } from "./ledger-state";
import { lockBodyScroll } from "./scroll-lock";

/**
 * The column picker: which columns a table shows, and in what order.
 *
 * Like the filter sheet, it owns no applied state. `selected` arrives parsed
 * from `?cols=` on the server, the draft lives here only while the panel is
 * open, and Apply navigates. The URL stays the one description of what the
 * table is showing — which is what a saved view stores, what an export
 * re-derives its columns from, and what a colleague opens when you paste the
 * link. A picker that kept its own copy of "the current columns" is how those
 * three start disagreeing.
 *
 * Reordering is two buttons rather than drag and drop. HTML5 drag and drop has
 * no keyboard story at all, this is a table people work in all day, and a drag
 * library would be the first runtime dependency in this tree.
 */

/** Matches COLUMNS_PARAM in _lib/saved-views.ts. Keep the two in step. */
const COLUMNS_PARAM = "cols";

/** Matches COLUMN_KEY and MAX_VIEW_COLUMNS in _lib/saved-views.ts. */
const COLUMN_KEY = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_COLUMNS = 64;

/**
 * What `serialiseColumns` does in `_lib/saved-views.ts`.
 *
 * Duplicated rather than imported because that module is `server-only` — it
 * reaches Prisma — and a client component importing it fails the build;
 * SavedViewTabs duplicates MAX_VIEW_NAME for the same reason. The two have to
 * agree: a key this writes that `parseColumns` would drop is a column that
 * reappears on the next reload.
 */
function serialiseColumns(keys: readonly string[]): string | null {
  const clean = [...new Set(keys.filter((key) => COLUMN_KEY.test(key)))].slice(0, MAX_COLUMNS);
  return clean.length === 0 ? null : clean.join(",");
}

/* -------------------------------------------------------------------------- */
/* Draft model — pure, so the ordering rules need no DOM                      */
/* -------------------------------------------------------------------------- */

export type PickerColumn = {
  /** The Ledger column's key, which is also what `?cols=` carries. */
  key: string;
  header: string;
  /**
   * The row's header cell. It cannot be hidden: a row with no primary column
   * has no accessible name, so the table becomes a grid of orphaned values.
   */
  primary?: boolean;
};

type DraftColumn = { key: string; header: string; primary: boolean; visible: boolean };

/**
 * The panel's list: every column the surface declares, visible ones first, in
 * the order the URL asked for.
 *
 * Keyed through a Map rather than an object literal, because the keys come
 * from a query string — `?cols=__proto__` must miss, not resolve.
 */
function draftFrom(columns: readonly PickerColumn[], selected: readonly string[]): DraftColumn[] {
  const declared = new Map(columns.map((column) => [column.key, column]));
  const chosen = [...new Set(selected.filter((key) => declared.has(key)))];

  // An empty `?cols=` means "whatever this surface shows by default", which is
  // every column it declared.
  const visible = new Set(chosen.length === 0 ? declared.keys() : chosen);
  // A primary column is shown whether or not the stored list mentions it: a
  // view saved before the surface gained one must not render nameless rows.
  for (const column of columns) if (column.primary) visible.add(column.key);

  const ordered = [...chosen, ...columns.map((column) => column.key).filter((key) => !chosen.includes(key))];

  // Visible first, so the rows being reordered sit together when the panel
  // opens. Done here and never on a toggle — a row that jumped out from under
  // the pointer as it was unchecked would be unusable.
  return [...ordered.filter((key) => visible.has(key)), ...ordered.filter((key) => !visible.has(key))].map(
    (key) => {
      const column = declared.get(key)!;
      return { key, header: column.header, primary: column.primary === true, visible: visible.has(key) };
    },
  );
}

/** Swap one row with its neighbour. Out of range is a no-op, not a wrap. */
function moved(draft: readonly DraftColumn[], index: number, delta: number): DraftColumn[] {
  const target = index + delta;
  if (index < 0 || index >= draft.length || target < 0 || target >= draft.length) return [...draft];
  const next = [...draft];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

function visibleKeys(draft: readonly DraftColumn[]): string[] {
  return draft.filter((column) => column.visible).map((column) => column.key);
}

/**
 * True when the draft is exactly what the surface declares, in its own order.
 *
 * Applying that writes no param at all, for the same reason "Reset to default"
 * clears it: a view pinning today's full column list would never pick up a
 * column added to the surface next month, and nobody would connect the missing
 * column to a tick box they set months earlier.
 */
function isDeclaredDefault(draft: readonly DraftColumn[], columns: readonly PickerColumn[]): boolean {
  const keys = visibleKeys(draft);
  return keys.length === columns.length && keys.every((key, index) => key === columns[index]!.key);
}

/* -------------------------------------------------------------------------- */
/* Client-only mount                                                          */
/* -------------------------------------------------------------------------- */

/**
 * False on the server, true on the client, with no state update in an effect.
 * Same shape as the copies in FilterSheet and Inspector, neither of which
 * exports it.
 */
const NO_OP_SUBSCRIBE = () => () => {};
function useIsClient(): boolean {
  return useSyncExternalStore(
    NO_OP_SUBSCRIBE,
    () => true,
    () => false,
  );
}

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

/* -------------------------------------------------------------------------- */
/* The picker                                                                 */
/* -------------------------------------------------------------------------- */

export type ColumnPickerProps = {
  open: boolean;
  onClose: () => void;
  /** Every column the surface declares, in its default order. */
  columns: readonly PickerColumn[];
  /** The applied list, parsed from `?cols=`. Empty means the default. */
  selected: readonly string[];
  basePath: string;
  query: QueryInput;
};

export function ColumnPicker({ open, onClose, columns, selected, basePath, query }: ColumnPickerProps) {
  const router = useRouter();
  const [draft, setDraft] = useState<DraftColumn[]>(() => draftFrom(columns, selected));
  const [wasOpen, setWasOpen] = useState(open);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const noteId = useId();
  const mounted = useIsClient();

  // Re-seed from the URL each time the panel opens, during render rather than
  // in an effect: a draft abandoned last time must never be applied over what
  // the table is showing now. React documents this as the way to adjust state
  // when a prop changes.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setDraft(draftFrom(columns, selected));
  }

  useEffect(() => {
    if (!open) return;
    // Remember who opened it: closing hands focus back to the trigger instead
    // of dropping it on <body>, where a keyboard user starts the page again.
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const timer = window.setTimeout(() => {
      const panel = panelRef.current;
      const target =
        panel?.querySelector<HTMLElement>("[data-ac-autofocus]") ?? panel?.querySelector<HTMLElement>(FOCUSABLE);
      target?.focus();
    }, 0);
    return () => {
      window.clearTimeout(timer);
      returnFocusRef.current?.focus();
    };
  }, [open]);

  // Shared counter, so closing this while another overlay is open does not
  // unlock the page underneath both of them.
  useEffect(() => {
    if (!open) return;
    return lockBodyScroll();
  }, [open]);

  const navigate = useCallback(
    (cols: string | null) => {
      // page: null — a column change can hide the column the table is ordered
      // by, and page 7 of an order you can no longer see is not a place to be
      // left standing.
      router.push(buildHref(basePath, query, { [COLUMNS_PARAM]: cols, page: null }));
      onClose();
    },
    [basePath, onClose, query, router],
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
        return;
      }
      // Tab out of a modal and you are tabbing through a page you cannot see.
      if (event.key !== "Tab") return;
      const focusables = panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (!focusables || focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    },
    [onClose],
  );

  if (!open || !mounted) return null;

  const shown = visibleKeys(draft).length;
  // The first row that can actually take focus. A disabled checkbox cannot, and
  // focus landing nowhere also costs the panel its Escape handler.
  const autofocusKey = draft.find((column) => !column.primary)?.key ?? null;

  return createPortal(
    // z-70, level with the filter sheet: both are raised from the same toolbar.
    <div className="ac-overlay fixed inset-0 z-[70] flex items-start justify-center p-4 sm:items-center" onKeyDown={handleKeyDown}>
      <button
        type="button"
        aria-label="Close the column picker"
        tabIndex={-1}
        onClick={onClose}
        className="absolute inset-0 cursor-default"
        style={{ background: "var(--ac-scrim)" }}
      />

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative flex max-h-full w-full max-w-[24rem] flex-col overflow-hidden rounded-[var(--ac-radius)]"
        style={{ background: "var(--ac-surface)", boxShadow: "var(--ac-shadow-overlay)" }}
      >
        <div
          className="flex items-start justify-between gap-3 border-b px-4 py-3"
          style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
        >
          <div>
            <h2 id={titleId} className="font-semibold" style={{ fontSize: "var(--ac-text-lg)", color: "var(--ac-ink)" }}>
              Columns
            </h2>
            <p className="mt-0.5" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
              {shown} of {columns.length} shown. The order here is the order in the table.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close the column picker"
            className="rounded-[var(--ac-radius-sm)] border p-1.5"
            style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-2)", background: "var(--ac-surface)" }}
          >
            <X aria-hidden style={{ width: 14, height: 14 }} />
          </button>
        </div>

        <ul className="ac-scroll flex-1 overflow-y-auto">
          {draft.map((column, index) => (
            <li
              key={column.key}
              className="flex items-center gap-2 border-b px-3 py-2 last:border-b-0"
              style={{ borderColor: "var(--ac-line)" }}
            >
              <label
                className="flex min-w-0 flex-1 items-center gap-2"
                style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}
              >
                <input
                  type="checkbox"
                  data-ac-autofocus={column.key === autofocusKey ? "" : undefined}
                  checked={column.visible}
                  disabled={column.primary}
                  aria-describedby={column.primary ? `${noteId}-${column.key}` : undefined}
                  onChange={() =>
                    setDraft((rows) =>
                      rows.map((row) => (row.key === column.key ? { ...row, visible: !row.visible } : row)),
                    )
                  }
                />
                <span className="truncate">{column.header}</span>
              </label>

              {column.primary && (
                <span
                  id={`${noteId}-${column.key}`}
                  className="shrink-0"
                  style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}
                >
                  Always shown — it names the row
                </span>
              )}

              <div className="flex shrink-0 items-center gap-1">
                {/*
                  aria-disabled, not disabled: the first row's "Move up" becomes
                  unusable the moment you move a column to the top, and a
                  disabled element cannot hold focus — a keyboard user would be
                  dropped onto <body> mid-reorder. The handler ignores the
                  out-of-range press instead.
                */}
                <button
                  type="button"
                  aria-label={`Move ${column.header} up`}
                  aria-disabled={index === 0}
                  // Located by key inside the updater rather than by the index
                  // this row was rendered at: two presses in one batch would
                  // otherwise have the second one swap the pre-move position.
                  onClick={() =>
                    setDraft((rows) => moved(rows, rows.findIndex((row) => row.key === column.key), -1))
                  }
                  className="rounded-[var(--ac-radius-sm)] border p-1"
                  style={{
                    borderColor: "var(--ac-line-strong)",
                    color: "var(--ac-ink-2)",
                    background: "var(--ac-surface)",
                    opacity: index === 0 ? 0.4 : 1,
                  }}
                >
                  <ArrowUp aria-hidden style={{ width: 13, height: 13 }} />
                </button>
                <button
                  type="button"
                  aria-label={`Move ${column.header} down`}
                  aria-disabled={index === draft.length - 1}
                  onClick={() =>
                    setDraft((rows) => moved(rows, rows.findIndex((row) => row.key === column.key), 1))
                  }
                  className="rounded-[var(--ac-radius-sm)] border p-1"
                  style={{
                    borderColor: "var(--ac-line-strong)",
                    color: "var(--ac-ink-2)",
                    background: "var(--ac-surface)",
                    opacity: index === draft.length - 1 ? 0.4 : 1,
                  }}
                >
                  <ArrowDown aria-hidden style={{ width: 13, height: 13 }} />
                </button>
              </div>
            </li>
          ))}
        </ul>

        {shown === 0 && (
          <p
            role="alert"
            className="mx-4 mb-2 mt-2 rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
            style={{ background: "var(--ac-danger-50)", color: "var(--ac-danger)", fontSize: "var(--ac-text-xs)" }}
          >
            Keep at least one column. An empty list would read as the default and show them all again.
          </p>
        )}

        <div
          className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3"
          style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
        >
          <button
            type="button"
            // Clears the param rather than writing out the full default list,
            // so the view keeps following the surface as its columns change.
            onClick={() => navigate(null)}
            disabled={selected.length === 0}
            className="rounded-[var(--ac-radius-sm)] px-2 py-1.5 font-semibold underline disabled:opacity-40"
            style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-xs)" }}
          >
            Reset to default
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-[var(--ac-radius-sm)] border px-3 py-2 font-semibold"
              style={{
                borderColor: "var(--ac-line-strong)",
                color: "var(--ac-ink-2)",
                background: "var(--ac-surface)",
                fontSize: "var(--ac-text-xs)",
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => navigate(isDeclaredDefault(draft, columns) ? null : serialiseColumns(visibleKeys(draft)))}
              disabled={shown === 0}
              className="rounded-[var(--ac-radius-sm)] px-4 py-2 font-bold disabled:opacity-40"
              style={{
                background: "var(--ac-navy-500)",
                color: "var(--ac-ink-on-fill)",
                fontSize: "var(--ac-text-xs)",
              }}
            >
              Apply
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * The toolbar trigger, with the shown/total count on it.
 *
 * Lives with the picker because the count comes from the same two props, and
 * because a panel with no way to open it is half a feature.
 */
export function ColumnPickerButton({
  columns,
  selected,
  basePath,
  query,
  label = "Columns",
}: Omit<ColumnPickerProps, "open" | "onClose"> & { label?: string }) {
  const [open, setOpen] = useState(false);
  // Through draftFrom, so the badge counts what the panel will show — not
  // `selected.length`, which is 0 for the default and misses a primary column
  // the stored list forgot.
  const shown = visibleKeys(draftFrom(columns, selected)).length;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 py-1.5 font-semibold"
        style={{
          borderColor: selected.length > 0 ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
          color: "var(--ac-ink-2)",
          background: "var(--ac-surface)",
          fontSize: "var(--ac-text-xs)",
        }}
      >
        <Columns3 aria-hidden style={{ width: 13, height: 13 }} />
        <span>{label}</span>
        <span style={{ color: "var(--ac-ink-3)" }}>
          {shown}/{columns.length}
        </span>
      </button>

      <ColumnPicker
        open={open}
        onClose={() => setOpen(false)}
        columns={columns}
        selected={selected}
        basePath={basePath}
        query={query}
      />
    </>
  );
}
