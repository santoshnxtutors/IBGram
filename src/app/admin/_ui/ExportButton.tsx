"use client";

import { useState } from "react";

import { requestExportAction } from "../_lib/export-actions";
import { ReasonDialog } from "./ReasonDialog";

/**
 * Export, with the consequence stated before the click.
 *
 * The button says how many rows will leave and whether a lead has to sign off,
 * so nobody discovers the approval step only after typing a reason. The server
 * still decides — `requestExport` recounts the rows and re-checks for personal
 * data — so `needsApproval` here is honest signposting rather than the gate.
 */

export type ExportButtonProps = {
  /** A key from EXPORT_SURFACES, e.g. "leads". */
  surface: string;
  /** How the table is named in the sentence: "Export 1,204 leads". */
  noun?: string;
  /** The serialised `f` filter parameter, so the server re-parses it. */
  filters?: string | null;
  /** Column keys in display order. Empty means the surface default. */
  columns?: readonly string[];
  rowCount: number;
  containsPii: boolean;
  /**
   * Whether this export will need sign-off. Computed on the server, because
   * the threshold lives in a `server-only` module — importing it here would
   * break the client bundle.
   */
  needsApproval: boolean;
  className?: string;
};

type Outcome =
  | { kind: "idle" }
  | { kind: "queued"; requestId: string }
  | { kind: "downloaded"; filename: string; rows: number };

/**
 * Thousands separators without `toLocaleString`: the server and the client can
 * resolve a different default locale, and the mismatch is a hydration error.
 */
function groupDigits(value: number): string {
  return String(Math.trunc(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function filenameFrom(disposition: string | null, fallback: string): string {
  const quoted = disposition?.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  return quoted?.[1]?.trim() || fallback;
}

export function ExportButton({
  surface,
  noun = "rows",
  filters = null,
  columns,
  rowCount,
  containsPii,
  needsApproval,
  className,
}: ExportButtonProps) {
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<"csv" | "xlsx">("csv");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome>({ kind: "idle" });

  const columnList = columns && columns.length > 0 ? [...columns] : null;

  async function download(reason: string): Promise<string> {
    const params = new URLSearchParams({ surface, format });
    if (filters) params.set("f", filters);
    if (columnList) params.set("columns", columnList.join(","));

    const response = await fetch(`/admin/api/export?${params.toString()}`, {
      // The reason travels in a header so it does not land in an access log or
      // a Referer. The route accepts it either way.
      headers: { "x-export-reason": reason },
      cache: "no-store",
    });

    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      throw new Error(body?.error ?? `The export failed (${response.status}).`);
    }

    const blob = await response.blob();
    const filename = filenameFrom(
      response.headers.get("content-disposition"),
      `${surface}.${format === "csv" ? "csv" : "xls"}`,
    );

    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    // Revoking in the same tick cancels the download in Safari and older
    // Chrome, so the handle is released once the click has been dispatched.
    window.setTimeout(() => URL.revokeObjectURL(href), 1000);

    return filename;
  }

  async function confirm(reason: string) {
    setBusy(true);
    setError(null);
    try {
      const result = await requestExportAction({
        surface,
        filters,
        columns: columnList,
        rowCount,
        format,
        reason,
      });

      if ("error" in result) {
        setError(result.error);
        return;
      }

      if (!result.immediate) {
        setOutcome({ kind: "queued", requestId: result.requestId });
        setOpen(false);
        return;
      }

      const filename = await download(reason);
      setOutcome({ kind: "downloaded", filename, rows: result.rowCount });
      setOpen(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The export failed.");
    } finally {
      setBusy(false);
    }
  }

  const rows = groupDigits(rowCount);
  const detail = needsApproval
    ? `${rows} ${noun}. This export needs an owner or lead to sign it off${
        containsPii ? ", because it contains personal data" : ", because of its size"
      }. Nothing leaves until they do.`
    : `${rows} ${noun} will be downloaded to this device and recorded against your name.`;

  return (
    <div className={className}>
      <div className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor={`export-format-${surface}`}>
          Export format
        </label>
        <select
          id={`export-format-${surface}`}
          value={format}
          onChange={(event) => setFormat(event.target.value === "xlsx" ? "xlsx" : "csv")}
          className="rounded-[var(--ac-radius-sm)] border px-2 py-2 font-semibold"
          style={{
            borderColor: "var(--ac-line-strong)",
            background: "var(--ac-surface)",
            color: "var(--ac-ink-2)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          <option value="csv">CSV</option>
          <option value="xlsx">Excel (.xls)</option>
        </select>

        <button
          type="button"
          onClick={() => {
            setError(null);
            setOutcome({ kind: "idle" });
            setOpen(true);
          }}
          disabled={rowCount === 0}
          className="rounded-[var(--ac-radius-sm)] px-3 py-2 font-bold disabled:opacity-40"
          style={{
            background: "var(--ac-navy-500)",
            color: "var(--ac-ink-on-fill)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          {rowCount === 0 ? "Nothing to export" : `Export ${rows} ${noun}`}
        </button>

        {needsApproval && rowCount > 0 && (
          <span
            className="rounded-[var(--ac-radius-sm)] px-2 py-1 font-semibold"
            style={{
              background: "var(--ac-warn-50)",
              color: "var(--ac-warn)",
              fontSize: "var(--ac-text-xs)",
            }}
          >
            {containsPii ? "Approval needed — personal data" : "Approval needed — large export"}
          </span>
        )}
      </div>

      {outcome.kind === "queued" && (
        <p
          role="status"
          className="mt-2 rounded-[var(--ac-radius-sm)] px-3 py-2"
          style={{
            background: "var(--ac-warn-50)",
            color: "var(--ac-warn)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          Sent for approval. Request <strong>{outcome.requestId.slice(-8)}</strong> is waiting on an owner or lead;
          the approval lapses after seven days.
        </p>
      )}

      {outcome.kind === "downloaded" && (
        <p
          role="status"
          className="mt-2 rounded-[var(--ac-radius-sm)] px-3 py-2"
          style={{
            background: "var(--ac-ok-50)",
            color: "var(--ac-ok)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          Downloaded {groupDigits(outcome.rows)} {noun} as <strong>{outcome.filename}</strong>.
        </p>
      )}

      {!open && error && (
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
        open={open}
        title={needsApproval ? `Request an export of ${rows} ${noun}` : `Export ${rows} ${noun}`}
        detail={detail}
        confirmLabel={needsApproval ? "Send for approval" : "Download"}
        tone={needsApproval ? "danger" : "normal"}
        busy={busy}
        error={error}
        onCancel={() => {
          if (busy) return;
          setOpen(false);
          setError(null);
        }}
        onConfirm={confirm}
      />
    </div>
  );
}
