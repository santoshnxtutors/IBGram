"use client";

import { useState } from "react";

import { ReasonDialog } from "../../_ui/ReasonDialog";
import { downloadAppLogAction, type AppLogDownloadInput } from "./actions";

/**
 * Download what is on screen as a text file, with a written reason.
 *
 * The server rebuilds the slice from the same query rather than trusting the
 * page's copy, so the file is exactly what the filters select — redacted the
 * same way — and the export row is written before the text comes back.
 */
export function AppLogDownload({ input, cap }: { input: AppLogDownloadInput; cap: number }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function confirm(reason: string) {
    setBusy(true);
    setError(null);

    let result: Awaited<ReturnType<typeof downloadAppLogAction>>;
    try {
      result = await downloadAppLogAction({ ...input, reason });
    } catch {
      setError("The download failed. Nothing left the building and nothing was logged.");
      setBusy(false);
      return;
    }
    setBusy(false);

    if ("error" in result) {
      setError(result.error);
      return;
    }

    const blob = new Blob([result.text], { type: "text/plain;charset=utf-8" });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = result.filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    // Revoking in the same tick cancels the download in Safari.
    globalThis.setTimeout(() => URL.revokeObjectURL(href), 1000);
    setDone(`${result.rowCount} entries downloaded, and the export is logged.`);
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
          style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-navy-500)", background: "var(--ac-surface)" }}
        >
          Download slice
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
        title="Download this log slice"
        detail={`The newest ${cap} entries that match the filters on screen, as a text file, redacted exactly as the page is. It is recorded against your name with the reason you give.`}
        confirmLabel="Download"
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
