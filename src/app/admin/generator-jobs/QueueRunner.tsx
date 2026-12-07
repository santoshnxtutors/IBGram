"use client";

import { useCallback, useRef, useState, type CSSProperties } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Play, Square } from "lucide-react";

import type { RunStep } from "../_lib/generator-queue";

import { enqueueGeneratorJobAction, runNextGeneratorItemAction } from "./actions";

/**
 * Start a run, and drive it.
 *
 * The loop lives here rather than on the server because one page per request
 * is what keeps a forty-page run inside the platform's request budget. Each
 * call does exactly one page and returns, so the bar below is the real count
 * of finished rows — not an animation that reaches 90% and waits.
 *
 * Stopping is honest too: it stops at the end of the page in flight, and the
 * job keeps its queued rows. Reopening it and pressing Run carries on.
 */

const PAGE_TYPES = ["city", "area", "sector", "society", "school", "subject", "programme"] as const;

export function NewRunForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <form
      action={async (form: FormData) => {
        setBusy(true);
        setError(null);
        const result = await enqueueGeneratorJobAction(form);
        setBusy(false);
        if (result.ok) router.push(`/admin/generator-jobs?job=${result.jobId}`);
        else setError(result.error);
      }}
      className="grid gap-3 sm:grid-cols-2"
    >
      <label className="flex flex-col gap-1">
        <span className="ac-section">Page type</span>
        <select name="pageType" defaultValue="area" className="h-9 rounded-[var(--ac-radius-sm)] border px-2" style={FIELD}>
          {PAGE_TYPES.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
      </label>

      <label className="flex flex-col gap-1">
        <span className="ac-section">City</span>
        <input name="cityName" placeholder="Gurgaon" className="h-9 rounded-[var(--ac-radius-sm)] border px-2" style={FIELD} />
      </label>

      <label className="flex flex-col gap-1 sm:col-span-2">
        <span className="ac-section">What the pages sell</span>
        <input
          name="serviceFocus"
          placeholder="IB home tutoring"
          className="h-9 rounded-[var(--ac-radius-sm)] border px-2"
          style={FIELD}
        />
      </label>

      <label className="flex flex-col gap-1 sm:col-span-2">
        <span className="ac-section">Places, one per line</span>
        <textarea
          name="places"
          rows={6}
          placeholder={"DLF Phase 5\nGolf Course Road\nSector 56"}
          className="rounded-[var(--ac-radius-sm)] border p-2"
          style={FIELD}
        />
        <span style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-xs)" }}>
          One page per line. Repeats are dropped. The keyword for each page is
          &ldquo;&lt;what the pages sell&gt; in &lt;place&gt;&rdquo;.
        </span>
      </label>

      <div className="sm:col-span-2">
        <button
          type="submit"
          disabled={busy}
          className="inline-flex h-9 items-center gap-2 rounded-[var(--ac-radius-sm)] border px-3 font-semibold disabled:opacity-50"
          style={{
            borderColor: "var(--ac-line-strong)",
            color: "var(--ac-navy-700)",
            background: "var(--ac-surface)",
            fontSize: "var(--ac-text-sm)",
          }}
        >
          <Play aria-hidden style={{ width: 14, height: 14 }} /> {busy ? "Queueing…" : "Queue the run"}
        </button>
        {error && (
          <p className="mt-2 flex items-start gap-1.5" role="alert" style={{ color: "var(--ac-danger)", fontSize: "var(--ac-text-sm)" }}>
            <AlertTriangle aria-hidden style={{ width: 13, height: 13, marginTop: 2, flexShrink: 0 }} />
            {error}
          </p>
        )}
      </div>
    </form>
  );
}

const FIELD: CSSProperties = {
  borderColor: "var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-sm)",
};

export function RunControls({
  jobId,
  queued,
  total,
  done,
}: {
  jobId: string;
  queued: number;
  total: number;
  done: number;
}) {
  const router = useRouter();
  const stopRef = useRef(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(done);
  const [note, setNote] = useState<string | null>(null);

  const run = useCallback(async () => {
    stopRef.current = false;
    setRunning(true);
    setNote(null);

    let finished = progress;
    // Bounded by the queue length, not `while (true)`: a server that kept
    // answering "generated" without consuming a row would otherwise spin here
    // forever against the database.
    for (let attempt = 0; attempt < queued + 1; attempt += 1) {
      if (stopRef.current) {
        setNote("Stopped. The remaining pages are still queued — press Run to carry on.");
        break;
      }
      const step: RunStep = await runNextGeneratorItemAction(jobId);
      if (step.status === "finished" || step.status === "error") {
        setNote(step.message);
        break;
      }
      finished += 1;
      setProgress(finished);
      setNote(step.message);
    }

    setRunning(false);
    router.refresh();
  }, [jobId, progress, queued, router]);

  const percent = total > 0 ? Math.round((progress / total) * 100) : 0;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {queued > 0 && (
          <button
            type="button"
            onClick={() => {
              if (running) stopRef.current = true;
              else void run();
            }}
            className="inline-flex h-9 items-center gap-2 rounded-[var(--ac-radius-sm)] border px-3 font-semibold"
            style={{
              borderColor: "var(--ac-line-strong)",
              color: running ? "var(--ac-danger)" : "var(--ac-navy-700)",
              background: "var(--ac-surface)",
              fontSize: "var(--ac-text-sm)",
            }}
          >
            {running ? (
              <>
                <Square aria-hidden style={{ width: 13, height: 13 }} /> Stop after this page
              </>
            ) : (
              <>
                <Play aria-hidden style={{ width: 13, height: 13 }} /> Run {queued} queued
              </>
            )}
          </button>
        )}
        <span className="ac-num" style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-sm)" }}>
          {progress} of {total} done
        </span>
      </div>

      <div
        role="progressbar"
        aria-valuenow={progress}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-label="Pages generated"
        className="h-1.5 w-full overflow-hidden rounded-full"
        style={{ background: "var(--ac-line)" }}
      >
        <div className="h-full" style={{ width: `${percent}%`, background: "var(--ac-navy-500)" }} />
      </div>

      {note && (
        <p aria-live="polite" style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-xs)" }}>
          {note}
        </p>
      )}
    </div>
  );
}
