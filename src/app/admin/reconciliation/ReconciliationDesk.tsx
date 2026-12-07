"use client";

import { useRef, useState, useTransition } from "react";

import {
  importSettlementAction,
  resolveMismatchAction,
  type ReconcileActionResult,
} from "../_lib/reconcile-actions";
import { ReasonDialog } from "../_ui/ReasonDialog";
import { RESOLUTIONS } from "./resolutions";

/**
 * The two controls on the reconciliation desk.
 *
 * Both are deliberately small. The import is a paste box and a file picker,
 * because the file Razorpay hands you is a CSV download and the first thing
 * anybody does with it is open it in a spreadsheet — so pasting a few rows out
 * of one has to work too.
 *
 * The resolve control is a choice followed by a sentence. There is no one-click
 * "resolve" anywhere on this screen, which is the whole reason the screen
 * exists: an unexplained difference between what the gateway settled and what
 * we recorded is either explained or still open.
 */

const CONTROL: React.CSSProperties = {
  height: "28px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink-2)",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  padding: "0 8px",
  cursor: "pointer",
};

export function SettlementImportPanel() {
  const [report, setReport] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [result, setResult] = useState<ReconcileActionResult | null>(null);
  const [pending, startTransition] = useTransition();
  const fileRef = useRef<HTMLInputElement | null>(null);

  function submit() {
    const form = new FormData();
    form.append("report", report);
    startTransition(async () => setResult(await importSettlementAction(form)));
  }

  async function takeFile(file: File | undefined) {
    if (!file) return;
    setFileName(file.name);
    setResult(null);
    // Read here rather than posting the file itself: the action takes text, so
    // the operator can see and correct exactly what is about to be imported
    // instead of trusting an upload they cannot inspect.
    setReport(await file.text());
  }

  const run = result?.ok ? result.run : undefined;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileRef}
          type="file"
          accept=".csv,text/csv,text/plain"
          aria-label="Settlement report CSV"
          onChange={(event) => void takeFile(event.target.files?.[0])}
          style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}
        />
        {fileName && (
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>{fileName}</span>
        )}
      </div>

      <label className="block">
        <span
          className="mb-1 block font-semibold"
          style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}
        >
          Or paste the report
        </span>
        <textarea
          value={report}
          onChange={(event) => setReport(event.target.value)}
          rows={6}
          spellCheck={false}
          disabled={pending}
          placeholder={"settlement_id,payment_id,order_id,amount,fee,tax,settled_at\nsetl_PA1,pay_A1,order_A1,12000.00,283.20,50.98,2026-11-09"}
          className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2 font-mono"
          style={{
            borderColor: "var(--ac-line-strong)",
            background: "var(--ac-surface)",
            color: "var(--ac-ink)",
            fontSize: "var(--ac-text-xs)",
          }}
        />
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={submit}
          disabled={pending || !report.trim()}
          style={{
            ...CONTROL,
            height: "30px",
            padding: "0 14px",
            border: "none",
            background: "var(--ac-navy-500)",
            color: "var(--ac-ink-on-fill)",
            fontSize: "var(--ac-text-sm)",
            opacity: pending || !report.trim() ? 0.5 : 1,
          }}
        >
          {pending ? "Reconciling…" : "Reconcile"}
        </button>
        <button
          type="button"
          onClick={() => {
            setReport("");
            setFileName(null);
            setResult(null);
            if (fileRef.current) fileRef.current.value = "";
          }}
          disabled={pending}
          style={CONTROL}
        >
          Clear
        </button>
      </div>

      {result && (
        <div
          role="status"
          className="rounded-[var(--ac-radius-sm)] border px-3 py-2"
          style={{
            borderColor: result.ok ? "var(--ac-line)" : "var(--ac-danger)",
            background: result.ok ? "var(--ac-surface-2)" : "var(--ac-danger-50)",
            fontSize: "var(--ac-text-xs)",
            color: result.ok ? "var(--ac-ink-2)" : "var(--ac-danger)",
          }}
        >
          <p className="font-semibold">{result.ok ? result.message : result.error}</p>
          {run && (
            <>
              <p className="mt-1">
                {run.lines} line{run.lines === 1 ? "" : "s"} compared · gateway {run.gatewayTotal} ·
                ours {run.localTotal} · {run.created} new queue row
                {run.created === 1 ? "" : "s"}
                {run.ignored > 0 && ` · ${run.ignored} non-payment row${run.ignored === 1 ? "" : "s"} skipped`}
              </p>
              {run.created === 0 && run.lines > 0 && (
                <p className="mt-1">
                  Nothing new was written, so this report had already been imported.
                </p>
              )}
              {/* Rows the parser could not read are shown, never counted as
                  clean. A reconciliation that silently drops three broken rows
                  reports a total that is simply wrong. */}
              {run.errors.length > 0 && (
                <ul className="mt-2 space-y-1" style={{ color: "var(--ac-danger)" }}>
                  {run.errors.slice(0, 8).map((error) => (
                    <li key={`${error.line}-${error.problem}`}>
                      Line {error.line}: {error.problem}
                    </li>
                  ))}
                  {run.errors.length > 8 && <li>…and {run.errors.length - 8} more.</li>}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function ResolveControl({ id, label }: { id: string; label: string }) {
  const [kind, setKind] = useState<string | null>(null);
  const [result, setResult] = useState<ReconcileActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  function confirm(reason: string) {
    if (!kind) return;
    const form = new FormData();
    form.append("id", id);
    form.append("resolution", kind);
    form.append("reason", reason);
    startTransition(async () => {
      const next = await resolveMismatchAction(form);
      setResult(next);
      // Stays open on failure so the typed reason is not lost.
      if (next.ok) setKind(null);
    });
  }

  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
      <select
        aria-label={`Resolve ${label} as`}
        value=""
        disabled={pending}
        style={{ ...CONTROL, cursor: pending ? "wait" : "pointer" }}
        onChange={(event) => {
          if (!event.target.value) return;
          setResult(null);
          setKind(event.target.value);
        }}
      >
        <option value="">Resolve as…</option>
        {RESOLUTIONS.map((resolution) => (
          <option key={resolution.value} value={resolution.value}>
            {resolution.label}
          </option>
        ))}
      </select>

      {result && !result.ok && (
        <span role="status" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-danger)" }}>
          {result.error}
        </span>
      )}

      <ReasonDialog
        open={kind !== null}
        title={`Resolve ${label}`}
        detail="This closes the mismatch. The reason is stored on the row and on the audit trail against your name."
        confirmLabel="Resolve"
        tone="normal"
        busy={pending}
        error={result && !result.ok ? result.error : null}
        onCancel={() => setKind(null)}
        onConfirm={confirm}
      />
    </span>
  );
}
