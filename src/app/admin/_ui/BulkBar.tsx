"use client";

import { useEffect, useRef, useState } from "react";

import { previewBulkAction, runBulkAction, undoBulkAction } from "../_lib/bulk-actions";
import type { BulkReportForClient } from "../_lib/bulk-actions";
import { previewMacroBulkAction, runMacroBulkAction, undoMacroBulkAction } from "../_lib/macro-bulk-actions";
import { MACRO_RUN_PREFIX } from "../_lib/macro-schema";
import type { MacroOption } from "./MacroMenu";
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
 *
 * Macros run from here too, through the same count-then-run confirm — which is
 * the only way to fire one at "every matching row": the toolbar's MacroMenu
 * refuses that, because it has no preview count. While a run is going the bar
 * polls `/admin/api/bulk/progress` and shows how far it has got.
 */

/** How often the bar asks how far a run has got. */
const PROGRESS_POLL_MS = 1000;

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
  /** This surface's macros (`listMacros`), offered under the actions. */
  macros?: readonly MacroOption[];
  onSelectAllMatching: () => void;
  onClear: () => void;
  /** Called after a run or an undo changed rows, so the surface can refresh. */
  onChanged?: () => void;
  /** Acting on the one record open in the inspector: no selection count, no Clear. */
  record?: boolean;
};

/** A registry action, or a macro dressed as one so every stage below handles both. */
type Choice = BulkBarAction & { macro?: MacroOption };

type Stage =
  | { kind: "idle" }
  | { kind: "confirm"; action: Choice; affected: number | null; describedFilters: string[] }
  | {
      kind: "running";
      action: Choice;
      rows: number;
      /** The server's clock when the run started; null when it could not be read (no meter then). */
      since: string | null;
    }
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

function macroChoice(macro: MacroOption): Choice {
  return { action: `macro:${macro.id}`, label: `Run "${macro.name}"`, value: macro.id, valueLabel: macro.name, macro };
}

/** The action a run is recorded under, which is what the progress poll matches on. */
function recordedAction(choice: Choice): string {
  return choice.macro ? `${MACRO_RUN_PREFIX}${choice.macro.name}` : choice.action;
}

const isMacroReport = (report: BulkReportForClient) => report.action.startsWith(MACRO_RUN_PREFIX);

/** The server's "now", so the poll never compares against the browser's clock. */
async function progressAnchor(): Promise<string | null> {
  try {
    const response = await fetch("/admin/api/bulk/progress", { cache: "no-store" });
    if (!response.ok) return null;
    const body = (await response.json()) as { now?: unknown };
    return typeof body.now === "string" ? body.now : null;
  } catch {
    return null;
  }
}

type Progress = { key: string; done: number; failed: number; total: number };

export function BulkBar({
  selection,
  totalMatching,
  filters,
  actions,
  macros = [],
  onSelectAllMatching,
  onClear,
  onChanged,
  record = false,
}: BulkBarProps) {
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [undoOpen, setUndoOpen] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const menuRef = useRef<HTMLDetailsElement | null>(null);

  // Which run the meter is for; a reading for an earlier run is never shown.
  const pollKey =
    stage.kind === "running" && stage.since ? `${recordedAction(stage.action)}\u0000${stage.since}` : null;
  const shownProgress = progress && progress.key === pollKey ? progress : null;

  useEffect(() => {
    if (!pollKey) return;
    const [action, since] = pollKey.split("\u0000");
    let stopped = false;
    const poll = async () => {
      try {
        const response = await fetch(
          `/admin/api/bulk/progress?${new URLSearchParams({ action: action ?? "", since: since ?? "" })}`,
          { cache: "no-store" },
        );
        if (!response.ok) return;
        const body = (await response.json()) as {
          operation: { totalRows: number; succeeded: number; failed: number } | null;
        };
        if (stopped || !body.operation) return;
        setProgress({
          key: pollKey,
          done: body.operation.succeeded,
          failed: body.operation.failed,
          total: body.operation.totalRows,
        });
      } catch {
        // The meter stalls; the run itself is unaffected and still reports.
      }
    };
    const timer = window.setInterval(() => void poll(), PROGRESS_POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [pollKey]);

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

  function choose(action: Choice) {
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
      const result = action.macro
        ? await previewMacroBulkAction({ macroId: action.macro.id, selection, filters: filters ?? null, reason })
        : await previewBulkAction({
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

    const since = await progressAnchor();
    setStage({ kind: "running", action, rows: affected, since });
    const result = action.macro
      ? await runMacroBulkAction({ macroId: action.macro.id, selection, filters: filters ?? null, reason })
      : await runBulkAction({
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

    const result = isMacroReport(report)
      ? await undoMacroBulkAction({ operationId: report.operationId, reason })
      : await undoBulkAction({ operationId: report.operationId, reason });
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
    const rows = `${fmt(stage.affected)} ${plural(stage.affected, "row", "rows")}`;
    const lines = [
      stage.action.macro
        ? `This will run "${stage.action.macro.name}" on ${rows}: ${stage.action.macro.description.join("; ")}.`
        : `This will set ${stage.action.label.replace(/^Set /, "").toLowerCase()} to "${stage.action.valueLabel}" on ${rows}.`,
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
        className={`${record ? "" : "sticky bottom-0 z-30 mt-3 "}flex flex-col gap-2 rounded-[var(--ac-radius)] border px-3 py-2.5 sm:flex-row sm:items-center sm:gap-3`}
        style={{
          background: "var(--ac-surface)",
          borderColor: "var(--ac-line-strong)",
          color: "var(--ac-ink)",
        }}
        role="group"
        aria-label={record ? "Actions on this record" : "Bulk actions"}
      >
        {stage.kind === "idle" || stage.kind === "confirm" ? (
          <>
            {!record && (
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
              </>
            )}

            {!record && <div className="sm:ml-auto" />}

            {actions.length === 0 && macros.length === 0 ? (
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
                  // On a record the bar sits at the LEFT of a narrow drawer, so
                  // a right-anchored menu ran off the drawer's left edge and its
                  // labels were cut off. There it opens rightward instead.
                  className={`absolute ${record ? "left-0" : "right-0"} top-full z-40 mt-1 max-h-72 w-64 max-w-[calc(100vw-2rem)] overflow-auto rounded-[var(--ac-radius-sm)] border py-1`}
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
                  {macros.length > 0 && (
                    <>
                      <p
                        className="ac-section border-t px-3 pb-1 pt-2"
                        style={{ borderColor: actions.length > 0 ? "var(--ac-line)" : "transparent" }}
                      >
                        Macros
                      </p>
                      {macros.map((macro) => (
                        <button
                          key={`macro:${macro.id}`}
                          type="button"
                          onClick={() => choose(macroChoice(macro))}
                          className="block w-full px-3 py-2 text-left"
                          style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}
                        >
                          Run <strong>{macro.name}</strong>
                          <span
                            className="mt-0.5 block"
                            style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}
                          >
                            {macro.description.join(" · ")}
                          </span>
                        </button>
                      ))}
                    </>
                  )}
                </div>
              </details>
            )}
          </>
        ) : null}

        {stage.kind === "running" && (
          <div className="flex min-w-0 flex-1 flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
            <p
              aria-live="polite"
              className="font-semibold"
              style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}
            >
              {shownProgress
                ? `${fmt(shownProgress.done + shownProgress.failed)} of ${fmt(shownProgress.total)} done${
                    shownProgress.failed > 0 ? ` — ${fmt(shownProgress.failed)} failed so far` : ""
                  }. Each row is recorded as it goes, so a failure part-way stops nothing else.`
                : `Working through ${fmt(stage.rows)} ${stage.rows === 1 ? "row" : "rows"}… each one is recorded as it goes, so a failure part-way stops nothing else.`}
            </p>
            <progress
              aria-label="Rows processed"
              max={shownProgress?.total ?? stage.rows}
              value={shownProgress ? shownProgress.done + shownProgress.failed : undefined}
              className="h-1.5 w-full sm:ml-auto sm:w-48"
              style={{ accentColor: "var(--ac-navy-500)" }}
            />
          </div>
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
      {isMacroReport(report) ? (
        <>
          &ldquo;{report.valueLabel}&rdquo; ran on{" "}
          <strong>
            {fmt(report.succeeded)} of {fmt(report.totalRows)}
          </strong>{" "}
          {plural(report.totalRows, "row", "rows")}
        </>
      ) : (
        <>
          <strong>
            {fmt(report.succeeded)} of {fmt(report.totalRows)}
          </strong>{" "}
          set to &ldquo;{report.valueLabel}&rdquo;
        </>
      )}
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
