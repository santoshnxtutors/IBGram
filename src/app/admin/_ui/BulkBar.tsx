"use client";

import { useRef, useState } from "react";

import { previewBulkAction, runBulkAction, undoBulkAction } from "../_lib/bulk-actions";
import type { BulkReportForClient } from "../_lib/bulk-actions";
import { ReasonDialog } from "./ReasonDialog";
import { selectionCount, type Selection } from "./ledger-state";

/**
 * The bar that appears once rows are selected, and the two-step confirm in
 * front of anything it runs.
 *
 * The sequence is deliberate. Clicking an action does not run it: it opens the
 * reason dialog, and the first confirm only *counts* — the server reports how
 * many rows actually match, which for "select all matching" is the number
 * nobody can work out by looking at the screen. The second confirm runs it.
 * One sentence, two clicks, and the count on screen when you commit is the
 * count from the database rather than the one the toolbar guessed.
 *
 * Afterwards the bar reports what happened per row and keeps an Undo button
 * for as long as the server says the window is open.
 */

export type BulkBarAction = {
  /** Registry key, e.g. "lead.status". Resolved server-side. */
  action: string;
  label: string;
  value: string;
  valueLabel: string;
  tone?: "danger" | "normal";
};

export type BulkBarProps = {
  selection: Selection;
  /** Rows matching the current filter, for "Select all N matching". */
  totalMatching: number;
  /** The serialised filter string from the URL (`f`), passed through verbatim. */
  filters?: string | null;
  actions: readonly BulkBarAction[];
  onSelectAllMatching: () => void;
  onClear: () => void;
  /** Called after a run or an undo changed rows, so the surface can refresh. */
  onChanged?: () => void;
};

type Stage =
  | { kind: "idle" }
  | { kind: "confirm"; action: BulkBarAction; affected: number | null; describedFilters: string[] }
  | { kind: "running"; action: BulkBarAction; rows: number }
  | { kind: "report"; report: BulkReportForClient }
  | { kind: "undoing"; report: BulkReportForClient }
  | {
      kind: "undone";
      report: BulkReportForClient;
      restored: number;
      failed: number;
      complete: boolean;
      failures: Array<{ entityId: string; error: string }>;
    };

const fmt = (value: number) => value.toLocaleString("en-IN");
const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

export function BulkBar({
  selection,
  totalMatching,
  filters,
  actions,
  onSelectAllMatching,
  onClear,
  onChanged,
}: BulkBarProps) {
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [undoOpen, setUndoOpen] = useState(false);
  const menuRef = useRef<HTMLDetailsElement | null>(null);

  const selected = selectionCount(selection, totalMatching);
  const activeReport =
    stage.kind === "report" || stage.kind === "undoing" || stage.kind === "undone" ? stage.report : null;
  const failureList = stage.kind === "undone" ? stage.failures : (activeReport?.failures ?? []);
  const moreFailures = stage.kind === "undone" ? 0 : (activeReport?.moreFailures ?? 0);

  // Nothing selected and nothing to report: the bar should not be in the way.
  if (selection.mode === "none" && stage.kind === "idle") return null;

  function closeMenu() {
    if (menuRef.current) menuRef.current.open = false;
  }

  function choose(action: BulkBarAction) {
    closeMenu();
    setError(null);
    setStage({ kind: "confirm", action, affected: null, describedFilters: [] });
  }

  function dismiss() {
    // Dismissing a *result* also drops the selection: those rows have just
    // changed, so keeping them ticked invites running a second action against
    // a set that no longer means what it did. Cancelling the confirm dialog
    // leaves the selection alone, because nothing happened to it.
    const hadResult = stage.kind !== "idle" && stage.kind !== "confirm";
    setError(null);
    setBusy(false);
    setStage({ kind: "idle" });
    if (hadResult) onClear();
  }

  /**
   * First confirm counts, second confirm runs. The dialog hands the typed
   * reason back on both clicks, so the same sentence covers the preview and the
   * run without being typed twice.
   */
  async function confirmRun(reason: string) {
    if (stage.kind !== "confirm") return;
    const { action, affected } = stage;
    setBusy(true);
    setError(null);

    if (affected === null) {
      const result = await previewBulkAction({
        action: action.action,
        value: action.value,
        selection,
        filters: filters ?? null,
        reason,
      });
      setBusy(false);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (result.affected === 0) {
        setError("Nothing matches this any more, so there is nothing to change.");
        return;
      }
      setStage({
        kind: "confirm",
        action,
        affected: result.affected,
        describedFilters: result.describedFilters,
      });
      return;
    }

    setStage({ kind: "running", action, rows: affected });
    const result = await runBulkAction({
      action: action.action,
      value: action.value,
      selection,
      filters: filters ?? null,
      reason,
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      setStage({ kind: "confirm", action, affected, describedFilters: stage.describedFilters });
      return;
    }
    setStage({ kind: "report", report: result.report });
    onChanged?.();
  }

  async function confirmUndo(reason: string) {
    if (stage.kind !== "report") return;
    const { report } = stage;
    setBusy(true);
    setError(null);
    setStage({ kind: "undoing", report });

    const result = await undoBulkAction({ operationId: report.operationId, reason });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      setStage({ kind: "report", report });
      return;
    }
    setUndoOpen(false);
    setStage({
      kind: "undone",
      report,
      restored: result.restored,
      failed: result.failed,
      complete: result.complete,
      failures: result.failures,
    });
    onChanged?.();
  }

  const confirmDetail = (() => {
    if (stage.kind !== "confirm") return undefined;
    if (stage.affected === null) {
      return `${fmt(selected)} ${plural(selected, "row is", "rows are")} selected. The exact number is counted in the database before anything changes.`;
    }
    const lines = [
      `This will set ${stage.action.label.replace(/^Set /, "").toLowerCase()} to "${stage.action.valueLabel}" on ${fmt(stage.affected)} ${plural(stage.affected, "row", "rows")}.`,
      // The exact deadline comes back with the report, computed on the server.
      // Repeating the window length here would be a second copy of
      // UNDO_WINDOW_DAYS that nothing keeps in step.
      "You can undo it afterwards.",
    ];
    if (stage.describedFilters.length > 0) lines.push(`Matching: ${stage.describedFilters.join("; ")}.`);
    return lines.join(" ");
  })();

  return (
    <>
      <div
        className="sticky bottom-0 z-30 mt-3 flex flex-col gap-2 rounded-[var(--ac-radius)] border px-3 py-2.5 sm:flex-row sm:items-center sm:gap-3"
        style={{
          background: "var(--ac-surface)",
          borderColor: "var(--ac-line-strong)",
          color: "var(--ac-ink)",
        }}
        role="group"
        aria-label="Bulk actions"
      >
        {stage.kind === "idle" || stage.kind === "confirm" ? (
          <>
            <p className="font-semibold" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
              {fmt(selected)} selected
            </p>

            {selection.mode === "ids" && totalMatching > selected && (
              <button
                type="button"
                onClick={onSelectAllMatching}
                className="rounded-[var(--ac-radius-sm)] border px-2.5 py-1.5 font-semibold"
                style={{
                  borderColor: "var(--ac-line-strong)",
                  background: "var(--ac-azure-50)",
                  color: "var(--ac-navy-700)",
                  fontSize: "var(--ac-text-xs)",
                }}
              >
                Select all {fmt(totalMatching)} matching
              </button>
            )}

            <button
              type="button"
              onClick={onClear}
              className="rounded-[var(--ac-radius-sm)] border px-2.5 py-1.5 font-semibold"
              style={{
                borderColor: "var(--ac-line)",
                background: "var(--ac-surface)",
                color: "var(--ac-ink-2)",
                fontSize: "var(--ac-text-xs)",
              }}
            >
              Clear
            </button>

            <div className="sm:ml-auto" />

            {actions.length === 0 ? (
              <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                You cannot change these rows in bulk.
              </p>
            ) : (
              // A native disclosure rather than a hand-rolled popover: it is
              // keyboard accessible, closes on Escape and needs no state.
              <details ref={menuRef} className="relative">
                <summary
                  className="cursor-pointer list-none rounded-[var(--ac-radius-sm)] px-3 py-1.5 font-bold"
                  style={{ background: "var(--ac-navy-500)", color: "#ffffff", fontSize: "var(--ac-text-xs)" }}
                >
                  Run an action
                </summary>
                <div
                  // Opens DOWNWARD. The bar renders in the Ledger's `banner`
                  // slot, directly under the toolbar, and `.ac-ledger` is
                  // `overflow: hidden` for its rounded corners — so a menu
                  // opening upward (`bottom-full`) was clipped away entirely
                  // and the bulk actions could not be clicked at all. Below the
                  // bar the table provides the room.
                  className="absolute right-0 top-full z-40 mt-1 max-h-72 w-64 overflow-auto rounded-[var(--ac-radius-sm)] border py-1"
                  style={{
                    background: "var(--ac-surface)",
                    borderColor: "var(--ac-line-strong)",
                    boxShadow: "var(--ac-shadow-overlay)",
                  }}
                >
                  {actions.map((action) => (
                    <button
                      key={`${action.action}:${action.value}`}
                      type="button"
                      onClick={() => choose(action)}
                      className="block w-full px-3 py-2 text-left"
                      style={{
                        fontSize: "var(--ac-text-sm)",
                        color: action.tone === "danger" ? "var(--ac-danger)" : "var(--ac-ink)",
                      }}
                    >
                      {action.label} → <strong>{action.valueLabel}</strong>
                    </button>
                  ))}
                </div>
              </details>
            )}
          </>
        ) : null}

        {stage.kind === "running" && (
          <p
            aria-live="polite"
            className="font-semibold"
            style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}
          >
            Working through {fmt(stage.rows)} {stage.rows === 1 ? "row" : "rows"}… each one is recorded as it
            goes, so a failure part-way stops nothing else.
          </p>
        )}

        {stage.kind === "undoing" && (
          <p
            aria-live="polite"
            className="font-semibold"
            style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}
          >
            Putting {fmt(stage.report.succeeded)} {stage.report.succeeded === 1 ? "row" : "rows"} back…
          </p>
        )}

        {stage.kind === "report" && (
          <>
            <ResultLine report={stage.report} />
            <div className="sm:ml-auto flex flex-wrap items-center gap-2">
              {stage.report.undoable && (
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setUndoOpen(true);
                  }}
                  className="rounded-[var(--ac-radius-sm)] border px-3 py-1.5 font-bold"
                  style={{
                    borderColor: "var(--ac-danger)",
                    background: "var(--ac-danger-50)",
                    color: "var(--ac-danger)",
                    fontSize: "var(--ac-text-xs)",
                  }}
                >
                  Undo
                </button>
              )}
              <button
                type="button"
                onClick={dismiss}
                className="rounded-[var(--ac-radius-sm)] border px-3 py-1.5 font-semibold"
                style={{
                  borderColor: "var(--ac-line)",
                  background: "var(--ac-surface)",
                  color: "var(--ac-ink-2)",
                  fontSize: "var(--ac-text-xs)",
                }}
              >
                Dismiss
              </button>
            </div>
          </>
        )}

        {stage.kind === "undone" && (
          <>
            <p style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
              <strong>
                {fmt(stage.restored)} {stage.restored === 1 ? "row" : "rows"} put back
              </strong>
              {stage.failed > 0
                ? ` — ${fmt(stage.failed)} could not be restored, so this stays undoable.`
                : "."}
            </p>
            <div className="sm:ml-auto">
              <button
                type="button"
                onClick={dismiss}
                className="rounded-[var(--ac-radius-sm)] border px-3 py-1.5 font-semibold"
                style={{
                  borderColor: "var(--ac-line)",
                  background: "var(--ac-surface)",
                  color: "var(--ac-ink-2)",
                  fontSize: "var(--ac-text-xs)",
                }}
              >
                Dismiss
              </button>
            </div>
          </>
        )}
      </div>

      {stage.kind === "report" && stage.report.undoable && (
        <p className="mt-1 px-3" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          {stage.report.undoNote}
        </p>
      )}

      {failureList.length > 0 && (
        <Failures
          title={stage.kind === "undone" ? "Could not be put back" : "Did not change"}
          failures={failureList}
          more={moreFailures}
        />
      )}

      {error && stage.kind !== "confirm" && !undoOpen && (
        <p
          role="alert"
          className="mt-2 rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
          style={{
            background: "var(--ac-danger-50)",
            color: "var(--ac-danger)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          {error}
        </p>
      )}

      <ReasonDialog
        open={stage.kind === "confirm"}
        title={
          stage.kind === "confirm"
            ? stage.affected === null
              ? `${stage.action.label}: check how many rows`
              : `${stage.action.label} on ${fmt(stage.affected)} ${stage.affected === 1 ? "row" : "rows"}`
            : ""
        }
        detail={confirmDetail}
        confirmLabel={
          stage.kind === "confirm" && stage.affected !== null
            ? `Yes — change ${fmt(stage.affected)} ${stage.affected === 1 ? "row" : "rows"}`
            : "Count the rows"
        }
        tone={stage.kind === "confirm" && stage.affected !== null ? "danger" : "normal"}
        busy={busy}
        error={error}
        onCancel={dismiss}
        onConfirm={confirmRun}
      />

      <ReasonDialog
        open={undoOpen}
        title="Undo this bulk change"
        detail={
          activeReport
            ? `Every row this changed goes back to the value it had before. ${fmt(activeReport.succeeded)} ${plural(
                activeReport.succeeded,
                "row",
                "rows",
              )} will be rewritten, and anything edited since will be overwritten.`
            : undefined
        }
        confirmLabel="Undo it"
        tone="danger"
        busy={busy}
        error={error}
        onCancel={() => {
          setUndoOpen(false);
          setError(null);
        }}
        onConfirm={confirmUndo}
      />
    </>
  );
}

function ResultLine({ report }: { report: BulkReportForClient }) {
  const allOk = report.failed === 0;
  return (
    <p aria-live="polite" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
      <strong>
        {fmt(report.succeeded)} of {fmt(report.totalRows)}
      </strong>{" "}
      set to &ldquo;{report.valueLabel}&rdquo;
      {allOk ? "." : ` — ${fmt(report.failed)} failed.`}
    </p>
  );
}

/** The per-row report: only the rows that failed, which are the actionable ones. */
function Failures({
  title,
  failures,
  more,
}: {
  title: string;
  failures: Array<{ entityId: string; error: string }>;
  more: number;
}) {
  if (failures.length === 0) return null;

  return (
    <div
      className="mt-2 overflow-hidden rounded-[var(--ac-radius-sm)] border"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <p
        className="px-3 py-1.5 font-semibold"
        style={{
          background: "var(--ac-danger-50)",
          color: "var(--ac-danger)",
          fontSize: "var(--ac-text-xs)",
        }}
      >
        {title}
      </p>
      <ul>
        {failures.map((row) => (
          <li
            key={row.entityId}
            className="flex flex-col gap-0.5 border-t px-3 py-1.5 sm:flex-row sm:gap-3"
            style={{ borderColor: "var(--ac-line)" }}
          >
            <code style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>{row.entityId}</code>
            <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>{row.error}</span>
          </li>
        ))}
      </ul>
      {more > 0 && (
        <p
          className="border-t px-3 py-1.5"
          style={{ borderColor: "var(--ac-line)", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}
        >
          and {fmt(more)} more — the full list is on the operation in the audit trail.
        </p>
      )}
    </div>
  );
}
