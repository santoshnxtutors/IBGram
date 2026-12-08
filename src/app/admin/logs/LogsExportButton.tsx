"use client";

import { useState } from "react";

import { ReasonDialog } from "../_ui/ReasonDialog";
import { requestLogExportAction } from "./_actions";

/**
 * Export, with the consequence stated before the click.
 *
 * The button says how many rows will leave and whether somebody has to sign
 * off, so nobody discovers the approval step only after typing a reason. The
 * server still decides — `requestLogExport` recounts the rows — so
 * `needsApproval` here is honest signposting rather than the gate.
 *
 * `needsApproval` arrives as a prop because the threshold lives in a
 * `server-only` module: importing it here would put a server module in the
 * client bundle and 500 every page in this route group.
 */
export function LogsExportButton({
  noun,
  request,
  action = requestLogExportAction,
  rowCount,
  needsApproval,
}: {
  noun: string;
  /** The filter on screen, sent with the reason: `{ surface, window, kind, q }` for a registry surface. */
  request: Record<string, string>;
  /** A page with its own row shape (the automation runs) passes its own server action. */
  action?: (input: Record<string, string>) => ReturnType<typeof requestLogExportAction>;
  rowCount: number;
  needsApproval: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function confirm(reason: string) {
    setBusy(true);
    setError(null);

    let result: Awaited<ReturnType<typeof requestLogExportAction>>;
    try {
      result = await action({ ...request, reason });
    } catch {
      setError("The export failed. Nothing left the building and nothing was logged.");
      setBusy(false);
      return;
    }
    setBusy(false);

    if ("error" in result) {
      setError(result.error);
      return;
    }

    if (result.immediate) {
      // The BOM keeps Excel from mangling non-ASCII names in the first column.
      const blob = new Blob([`﻿${result.csv}`], { type: "text/csv;charset=utf-8" });
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = result.filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      // Revoking in the same tick cancels the download in Safari.
      globalThis.setTimeout(() => URL.revokeObjectURL(href), 1000);
      setDone(`${result.rowCount} rows downloaded, and the export is logged.`);
    } else {
      setDone("Queued for sign-off. It appears in the pending list on the Exports surface.");
    }
    setOpen(false);
  }

  return (
    <>
      <span className="inline-flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => {
            setError(null);
            setDone(null);
            setOpen(true);
          }}
          className="rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-xs)] font-semibold"
          style={{
            borderColor: "var(--ac-line-strong)",
            color: "var(--ac-navy-500)",
            background: "var(--ac-surface)",
          }}
        >
          {needsApproval ? "Request export" : "Export CSV"}
        </button>
        {done && (
          <span role="status" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
            {done}
          </span>
        )}
        {error && !open && (
          <span role="alert" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-danger)" }}>
            {error}
          </span>
        )}
      </span>

      <ReasonDialog
        open={open}
        title={needsApproval ? `Request ${rowCount} ${noun}` : `Export ${rowCount} ${noun}`}
        detail={
          needsApproval
            ? "More rows than the console releases without sign-off, so this raises a request an owner or a lead has to decide. Nothing is built until they do, and both steps are logged against your name."
            : "The file carries exactly what is on screen, with contact details masked the same way. It is recorded against your name with the reason you give."
        }
        confirmLabel={needsApproval ? "Request" : "Export"}
        tone="normal"
        error={error}
        busy={busy}
        onCancel={() => {
          setOpen(false);
          setError(null);
        }}
        onConfirm={confirm}
      />
    </>
  );
}
