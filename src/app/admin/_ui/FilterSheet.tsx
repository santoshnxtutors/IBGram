"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Filter, Plus, X } from "lucide-react";

import {
  FILTER_PARAM,
  MULTI_VALUE_OPERATORS,
  OPERATORS_BY_TYPE,
  OPERATOR_LABELS,
  VALUELESS_OPERATORS,
  type FilterClause,
  type FilterField,
  type FilterOperator,
  serialiseFilters,
  validateFilters,
} from "./ledger-filters";
import { type QueryInput, buildHref } from "./ledger-state";
import { lockBodyScroll } from "./scroll-lock";

/**
 * The filter sheet: build a typed filter, then put it in the URL and leave.
 *
 * The sheet owns no applied state. `clauses` arrives already parsed and
 * validated on the server, the draft lives here only while the panel is open,
 * and Apply navigates. That is deliberate: the moment a sheet keeps its own
 * copy of "the current filter", the URL and the table can disagree — and the
 * table is what the operator believes, while the URL is what bulk actions and
 * exports re-derive their row set from. One of them being stale is how a bulk
 * action touches a different set than the one on screen.
 *
 * Operators are never invented here. Each field is offered exactly what
 * `OPERATORS_BY_TYPE` (or its own narrower `operators`) permits, and the draft
 * goes through the same `validateFilters` the server runs before it is allowed
 * into the query string.
 */

/* -------------------------------------------------------------------------- */
/* Draft model — pure, so the shaping rules are testable without a DOM        */
/* -------------------------------------------------------------------------- */

type DraftRow = {
  /** Stable React key across adds and removes; index keys reorder inputs. */
  id: number;
  key: string;
  op: FilterOperator;
  /** Always the shape the operator needs: [], [one], [low, high] or many. */
  values: string[];
};

function operatorsFor(field: FilterField): readonly FilterOperator[] {
  return field.operators ?? OPERATORS_BY_TYPE[field.type];
}

/** Reshape values when the operator changes, keeping what still fits. */
function shapeValues(op: FilterOperator, values: readonly string[]): string[] {
  if (VALUELESS_OPERATORS.has(op)) return [];
  if (op === "between") return [values[0] ?? "", values[1] ?? ""];
  if (op === "in") return values.filter((value) => value !== "");
  return [values[0] ?? ""];
}

function draftFrom(clauses: readonly FilterClause[], fields: readonly FilterField[]): DraftRow[] {
  const byKey = new Map(fields.map((field) => [field.key, field]));
  return clauses
    // A clause for a field this surface no longer publishes cannot be rendered
    // or re-applied, so it is dropped rather than shown as a broken row.
    .filter((clause) => byKey.has(clause.key))
    .map((clause, index) => ({
      id: index + 1,
      key: clause.key,
      op: clause.op,
      values: shapeValues(
        clause.op,
        Array.isArray(clause.value) ? clause.value : clause.value === undefined ? [] : [clause.value],
      ),
    }));
}

function nextId(rows: readonly DraftRow[]): number {
  return rows.reduce((max, row) => Math.max(max, row.id), 0) + 1;
}

/**
 * A row nobody can act on yet.
 *
 * Also the gate that keeps a half-filled row out of the URL: an empty value
 * serialises to `key:is:` which `parseFilters` discards, and a one-sided
 * `between` to `key:between:a` which it also discards — both would look like
 * the filter applied and then quietly did nothing.
 */
function isIncomplete(row: DraftRow): boolean {
  if (VALUELESS_OPERATORS.has(row.op)) return false;
  if (row.op === "in") return row.values.every((value) => value.trim() === "");
  if (row.op === "between") return row.values.length < 2 || row.values.some((value) => value.trim() === "");
  return (row.values[0] ?? "").trim() === "";
}

function toClauses(draft: readonly DraftRow[]): FilterClause[] {
  return draft.map((row) => {
    if (VALUELESS_OPERATORS.has(row.op)) return { key: row.key, op: row.op };
    if (MULTI_VALUE_OPERATORS.has(row.op)) {
      return { key: row.key, op: row.op, value: row.values.map((value) => value.trim()).filter(Boolean) };
    }
    return { key: row.key, op: row.op, value: (row.values[0] ?? "").trim() };
  });
}

/* -------------------------------------------------------------------------- */
/* Client-only mount                                                          */
/* -------------------------------------------------------------------------- */

/**
 * False on the server, true on the client, without a state update in an effect.
 *
 * Duplicated from ReasonDialog rather than shared: it does not export the hook
 * and that file belongs to another surface. Eight lines beats editing it.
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
/* The sheet                                                                  */
/* -------------------------------------------------------------------------- */

export type FilterSheetProps = {
  open: boolean;
  onClose: () => void;
  /**
   * The surface's allow-list, narrowed to this viewer: pass
   * `heldFields(surface.filterFields, ctx.capabilities)`, so a money field they
   * do not hold is neither offered here nor named in the page at all.
   */
  fields: readonly FilterField[];
  /** Applied clauses, parsed and validated server-side from the URL. */
  clauses: readonly FilterClause[];
  basePath: string;
  query: QueryInput;
};

export function FilterSheet({ open, onClose, fields, clauses, basePath, query }: FilterSheetProps) {
  const router = useRouter();
  const [draft, setDraft] = useState<DraftRow[]>(() => draftFrom(clauses, fields));
  const [wasOpen, setWasOpen] = useState(open);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const groupId = useId();
  const mounted = useIsClient();

  const byKey = useMemo(() => new Map(fields.map((field) => [field.key, field])), [fields]);

  // Re-seed from the URL each time the sheet opens, during render rather than
  // in an effect: a draft abandoned last time must never be submitted against
  // the filter that is applied now. React documents this as the way to adjust
  // state when a prop changes.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setDraft(draftFrom(clauses, fields));
      setError(null);
    }
  }

  useEffect(() => {
    if (!open) return;
    // Remember who opened the sheet: closing must hand focus back to the
    // trigger, not drop it on <body> where a keyboard user has to start again.
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const timer = window.setTimeout(() => {
      const panel = panelRef.current;
      const target = panel?.querySelector<HTMLElement>("[data-ac-autofocus]") ?? panel?.querySelector<HTMLElement>(FOCUSABLE);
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

  const update = useCallback((id: number, change: (row: DraftRow) => DraftRow) => {
    setDraft((rows) => rows.map((row) => (row.id === id ? change(row) : row)));
    setError(null);
  }, []);

  const addRow = useCallback(() => {
    const field = fields[0];
    if (!field) return;
    setDraft((rows) => [
      ...rows,
      { id: nextId(rows), key: field.key, op: operatorsFor(field)[0] ?? "is", values: shapeValues(operatorsFor(field)[0] ?? "is", []) },
    ]);
    setError(null);
  }, [fields]);

  const removeRow = useCallback((id: number) => {
    setDraft((rows) => rows.filter((row) => row.id !== id));
    setError(null);
  }, []);

  const navigate = useCallback(
    (next: readonly FilterClause[]) => {
      // page: null — a filter change makes page 7 a slice of a different result
      // set, so every apply returns to the first page.
      router.push(
        buildHref(basePath, query, { [FILTER_PARAM]: serialiseFilters(next), page: null }),
      );
      onClose();
    },
    [basePath, onClose, query, router],
  );

  const incomplete = draft.filter(isIncomplete).length;

  const apply = useCallback(() => {
    const built = toClauses(draft);
    const valid = validateFilters(built, fields);
    if (valid.length !== built.length) {
      // The UI should make this unreachable (fields come from the allow-list,
      // enum values from a select). If it ever happens, say so instead of
      // navigating to a URL that silently carries fewer filters.
      setError("One of those filters is not allowed on this table. Change it or remove it.");
      return;
    }
    navigate(valid);
  }, [draft, fields, navigate]);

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

  /** The value control for one row. A function, not a nested component. */
  function renderValue(field: FilterField, row: DraftRow) {
    if (VALUELESS_OPERATORS.has(row.op)) return null;

    const inputType = field.type === "number" ? "number" : field.type === "date" ? "date" : "text";
    // Bound to a local so the narrowing survives into the callbacks below.
    const choices = field.options;
    const setValue = (index: number, value: string) =>
      update(row.id, (current) => {
        const values = [...current.values];
        values[index] = value;
        return { ...current, values };
      });

    if (field.type === "boolean") {
      return (
        <div className="flex items-center gap-3" role="radiogroup" aria-label={`${field.label} value`}>
          {[
            { value: "true", label: "Yes" },
            { value: "false", label: "No" },
          ].map((choice) => (
            <label key={choice.value} className="inline-flex items-center gap-1.5" style={{ fontSize: "var(--ac-text-sm)" }}>
              <input
                type="radio"
                name={`${groupId}-${row.id}`}
                value={choice.value}
                checked={row.values[0] === choice.value}
                onChange={() => setValue(0, choice.value)}
              />
              <span>{choice.label}</span>
            </label>
          ))}
        </div>
      );
    }

    if (choices && row.op === "in") {
      const chosen = new Set(row.values);
      return (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={`${field.label} values`}>
          {choices.map((option) => {
            const checked = chosen.has(option.value);
            return (
              <label
                key={option.value}
                className="inline-flex items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-2 py-1"
                style={{
                  borderColor: checked ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
                  background: checked ? "var(--ac-navy-50)" : "var(--ac-surface)",
                  color: "var(--ac-ink-2)",
                  fontSize: "var(--ac-text-xs)",
                }}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() =>
                    update(row.id, (current) => ({
                      ...current,
                      values: checked
                        ? current.values.filter((value) => value !== option.value)
                        : [...current.values, option.value],
                    }))
                  }
                />
                <span>{option.label}</span>
              </label>
            );
          })}
        </div>
      );
    }

    if (choices) {
      return (
        <select
          value={row.values[0] ?? ""}
          onChange={(event) => setValue(0, event.target.value)}
          aria-label={`${field.label} value`}
          className="w-full rounded-[var(--ac-radius-sm)] border px-2 py-1.5"
          style={{
            borderColor: "var(--ac-line-strong)",
            background: "var(--ac-surface)",
            color: "var(--ac-ink)",
            fontSize: "var(--ac-text-sm)",
          }}
        >
          <option value="">Choose a value…</option>
          {choices.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    }

    if (row.op === "between") {
      return (
        <div className="flex items-center gap-2">
          <input
            type={inputType}
            value={row.values[0] ?? ""}
            onChange={(event) => setValue(0, event.target.value)}
            aria-label={`${field.label} from`}
            className="w-full rounded-[var(--ac-radius-sm)] border px-2 py-1.5"
            style={{
              borderColor: "var(--ac-line-strong)",
              background: "var(--ac-surface)",
              color: "var(--ac-ink)",
              fontSize: "var(--ac-text-sm)",
            }}
          />
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>and</span>
          <input
            type={inputType}
            value={row.values[1] ?? ""}
            onChange={(event) => setValue(1, event.target.value)}
            aria-label={`${field.label} to`}
            className="w-full rounded-[var(--ac-radius-sm)] border px-2 py-1.5"
            style={{
              borderColor: "var(--ac-line-strong)",
              background: "var(--ac-surface)",
              color: "var(--ac-ink)",
              fontSize: "var(--ac-text-sm)",
            }}
          />
        </div>
      );
    }

    // `in` on a field with no declared options (an id list, say): one comma-
    // separated box. Split on change and joined back with a bare comma, so the
    // text never shifts under the cursor mid-typing.
    const isList = row.op === "in";
    return (
      <input
        type={isList ? "text" : inputType}
        value={isList ? row.values.join(",") : (row.values[0] ?? "")}
        onChange={(event) =>
          isList
            ? update(row.id, (current) => ({ ...current, values: event.target.value.split(",") }))
            : setValue(0, event.target.value)
        }
        aria-label={`${field.label} value`}
        placeholder={isList ? "Comma-separated" : undefined}
        inputMode={field.type === "number" ? "decimal" : undefined}
        className="w-full rounded-[var(--ac-radius-sm)] border px-2 py-1.5"
        style={{
          borderColor: "var(--ac-line-strong)",
          background: "var(--ac-surface)",
          color: "var(--ac-ink)",
          fontSize: "var(--ac-text-sm)",
        }}
      />
    );
  }

  return createPortal(
    <div className="ac-overlay fixed inset-0 z-[70] flex justify-end" onKeyDown={handleKeyDown}>
      <button
        type="button"
        aria-label="Close filters"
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
        className="relative flex h-full w-full max-w-[26rem] flex-col"
        style={{ background: "var(--ac-surface)", boxShadow: "var(--ac-shadow-overlay)" }}
      >
        <div
          className="flex items-start justify-between gap-3 border-b px-4 py-3"
          style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
        >
          <div>
            <h2 id={titleId} className="font-semibold" style={{ fontSize: "var(--ac-text-lg)", color: "var(--ac-ink)" }}>
              Filters
            </h2>
            <p className="mt-0.5" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
              Every filter lives in the link, so this view is pasteable.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close filters"
            className="rounded-[var(--ac-radius-sm)] border p-1.5"
            style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-2)", background: "var(--ac-surface)" }}
          >
            <X aria-hidden style={{ width: 14, height: 14 }} />
          </button>
        </div>

        <div className="ac-scroll flex-1 space-y-3 overflow-y-auto px-4 py-4">
          {draft.length === 0 && (
            <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
              No filters. The table is showing everything you have access to.
            </p>
          )}

          {draft.map((row, rowIndex) => {
            const field = byKey.get(row.key);
            if (!field) return null;
            const ops = operatorsFor(field);
            return (
              <div
                key={row.id}
                className="space-y-2 rounded-[var(--ac-radius-sm)] border p-3"
                style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
              >
                <div className="flex items-center gap-2">
                  <span className="ac-section" style={{ minWidth: "2.25rem" }}>
                    {rowIndex === 0 ? "Where" : "And"}
                  </span>
                  <select
                    data-ac-autofocus={rowIndex === 0 ? "" : undefined}
                    value={row.key}
                    onChange={(event) => {
                      const next = byKey.get(event.target.value);
                      if (!next) return;
                      const op = operatorsFor(next)[0] ?? "is";
                      // A value typed for a date means nothing on an enum, so
                      // switching fields starts the row's value over.
                      update(row.id, (current) => ({ ...current, key: next.key, op, values: shapeValues(op, []) }));
                    }}
                    aria-label={`Filter ${rowIndex + 1} field`}
                    className="min-w-0 flex-1 rounded-[var(--ac-radius-sm)] border px-2 py-1.5"
                    style={{
                      borderColor: "var(--ac-line-strong)",
                      background: "var(--ac-surface)",
                      color: "var(--ac-ink)",
                      fontSize: "var(--ac-text-sm)",
                    }}
                  >
                    {fields.map((candidate) => (
                      <option key={candidate.key} value={candidate.key}>
                        {candidate.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => removeRow(row.id)}
                    aria-label={`Remove the ${field.label} filter`}
                    className="rounded-[var(--ac-radius-sm)] border p-1.5"
                    style={{
                      borderColor: "var(--ac-line-strong)",
                      color: "var(--ac-ink-2)",
                      background: "var(--ac-surface)",
                    }}
                  >
                    <X aria-hidden style={{ width: 13, height: 13 }} />
                  </button>
                </div>

                <select
                  value={row.op}
                  onChange={(event) => {
                    const op = event.target.value as FilterOperator;
                    // Only operators this field published are selectable, so a
                    // tampered <option> cannot widen what reaches the compiler.
                    if (!ops.includes(op)) return;
                    update(row.id, (current) => ({ ...current, op, values: shapeValues(op, current.values) }));
                  }}
                  aria-label={`Filter ${rowIndex + 1} operator`}
                  className="w-full rounded-[var(--ac-radius-sm)] border px-2 py-1.5"
                  style={{
                    borderColor: "var(--ac-line-strong)",
                    background: "var(--ac-surface)",
                    color: "var(--ac-ink)",
                    fontSize: "var(--ac-text-sm)",
                  }}
                >
                  {ops.map((op) => (
                    <option key={op} value={op}>
                      {OPERATOR_LABELS[op]}
                    </option>
                  ))}
                </select>

                {renderValue(field, row)}

                {isIncomplete(row) && (
                  <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-warn)" }}>
                    {row.op === "between" ? "Give both ends of the range." : "Give this filter a value."}
                  </p>
                )}
                {field.pii && (
                  <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                    Personal data — exporting this view will need approval.
                  </p>
                )}
              </div>
            );
          })}

          <button
            type="button"
            onClick={addRow}
            data-ac-autofocus={draft.length === 0 ? "" : undefined}
            disabled={fields.length === 0}
            className="inline-flex items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 py-2 font-semibold disabled:opacity-50"
            style={{
              borderColor: "var(--ac-line-strong)",
              color: "var(--ac-navy-700)",
              background: "var(--ac-surface)",
              fontSize: "var(--ac-text-xs)",
            }}
          >
            <Plus aria-hidden style={{ width: 13, height: 13 }} />
            Add filter
          </button>
        </div>

        {error && (
          <p
            role="alert"
            className="mx-4 mb-2 rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
            style={{ background: "var(--ac-danger-50)", color: "var(--ac-danger)", fontSize: "var(--ac-text-xs)" }}
          >
            {error}
          </p>
        )}

        <div
          className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3"
          style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
        >
          <button
            type="button"
            onClick={() => {
              setDraft([]);
              // Clearing is an action, not a draft edit: it applies at once, so
              // "Clear all" followed by closing the sheet cannot leave the old
              // filter in the URL looking cleared.
              navigate([]);
            }}
            disabled={draft.length === 0 && clauses.length === 0}
            className="rounded-[var(--ac-radius-sm)] px-2 py-1.5 font-semibold underline disabled:opacity-40"
            style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-xs)" }}
          >
            Clear all
          </button>

          <div className="flex items-center gap-2">
            {incomplete > 0 && (
              <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-warn)" }}>
                {incomplete} unfinished
              </span>
            )}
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
              onClick={apply}
              disabled={incomplete > 0}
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
 * The toolbar trigger, with the applied count on it.
 *
 * Lives with the sheet because the count comes from the same `clauses` prop,
 * and because a sheet with no way to open it is half a feature.
 */
export function FilterButton({
  fields,
  clauses,
  basePath,
  query,
  label = "Filter",
}: Omit<FilterSheetProps, "open" | "onClose"> & { label?: string }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 py-1.5 font-semibold"
        style={{
          borderColor: clauses.length > 0 ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
          color: "var(--ac-ink-2)",
          background: "var(--ac-surface)",
          fontSize: "var(--ac-text-xs)",
        }}
      >
        <Filter aria-hidden style={{ width: 13, height: 13 }} />
        <span>{label}</span>
        {clauses.length > 0 && (
          <span
            className="rounded-full px-1.5 font-bold"
            style={{
              background: "var(--ac-navy-500)",
              color: "var(--ac-ink-on-fill)",
              fontSize: "var(--ac-text-xs)",
            }}
          >
            {clauses.length}
          </span>
        )}
      </button>

      <FilterSheet
        open={open}
        onClose={() => setOpen(false)}
        fields={fields}
        clauses={clauses}
        basePath={basePath}
        query={query}
      />
    </>
  );
}
