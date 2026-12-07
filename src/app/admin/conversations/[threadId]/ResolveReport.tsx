"use client";

import { useState, useTransition } from "react";

import { resolveReportAction, type ResolveReportResult } from "./report-actions";

const FIELD: React.CSSProperties = {
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-xs)",
  padding: "6px 8px",
};

const CONTROL: React.CSSProperties = {
  height: "30px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-navy-500)",
  background: "var(--ac-navy-500)",
  color: "var(--ac-ink-on-fill)",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  padding: "0 10px",
  cursor: "pointer",
};

/** The floor `resolveReportAction` enforces, so the button turns on when the server would accept. */
const MIN_RESOLUTION = 8;

/**
 * Close one open report, as actioned or dismissed, with the words saying what
 * was done.
 *
 * The words are not optional: the database refuses a closed report without a
 * date and a written resolution, because a resolution nobody can read back is
 * a resolution nobody can audit. So the button stays off until there are some.
 *
 * `threadId` is null in the queue, which shows every report and so has no
 * conversation to hold the close to.
 */
export function ResolveReport({ reportId, threadId }: { reportId: string; threadId: string | null }) {
  const [outcome, setOutcome] = useState<"actioned" | "dismissed">("actioned");
  const [resolution, setResolution] = useState("");
  const [result, setResult] = useState<ResolveReportResult | null>(null);
  const [pending, startTransition] = useTransition();

  if (result?.ok) {
    return (
      <p role="status" style={{ marginTop: "8px", fontSize: "var(--ac-text-xs)", color: "var(--ac-ok)" }}>
        {result.message}
      </p>
    );
  }

  const submit = () => {
    const form = new FormData();
    form.set("reportId", reportId);
    if (threadId) form.set("threadId", threadId);
    form.set("outcome", outcome);
    form.set("resolution", resolution);
    startTransition(async () => setResult(await resolveReportAction(form)));
  };

  return (
    <div style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "6px" }}>
      <label htmlFor={`resolution-${reportId}`} className="ac-section">
        What was done
      </label>
      <textarea
        id={`resolution-${reportId}`}
        value={resolution}
        onChange={(event) => setResolution(event.target.value)}
        rows={2}
        maxLength={2000}
        placeholder="Spoke to the tutor and recorded a warning on their file."
        style={{ ...FIELD, resize: "vertical" }}
      />
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
        <select
          aria-label="Outcome"
          value={outcome}
          onChange={(event) => setOutcome(event.target.value === "dismissed" ? "dismissed" : "actioned")}
          style={{ ...FIELD, height: "30px", padding: "0 8px" }}
        >
          <option value="actioned">Actioned</option>
          <option value="dismissed">Dismissed</option>
        </select>
        <button
          type="button"
          onClick={submit}
          disabled={pending || resolution.trim().length < MIN_RESOLUTION}
          style={{ ...CONTROL, opacity: pending || resolution.trim().length < MIN_RESOLUTION ? 0.55 : 1 }}
        >
          {pending ? "Closing…" : "Close report"}
        </button>
        {result && !result.ok && (
          <span role="alert" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-danger)" }}>
            {result.error}
          </span>
        )}
      </div>
    </div>
  );
}
