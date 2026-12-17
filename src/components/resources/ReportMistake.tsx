"use client";

import { useState, useTransition } from "react";

import { reportMistakeAction } from "@/app/(dashboard)/student/resources/actions";

/**
 * Under a marked question: "Something wrong with this question?" opens a
 * short form. The report goes to the IBGram team's review queue.
 */
export function ReportMistake({ slug, questionId, parts }: { slug: string; questionId: string; parts: string[] }) {
  const [open, setOpen] = useState(false);
  const [part, setPart] = useState("");
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (done) {
    return (
      <p role="status" className="mt-4 text-[13px] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
        {done}
      </p>
    );
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="mt-4 text-[13px] font-semibold underline underline-offset-2" style={{ color: "var(--ac-ink-3)" }}>
        Something wrong with this question?
      </button>
    );
  }

  function send() {
    setError(null);
    start(async () => {
      const result = await reportMistakeAction(slug, { questionId, part: part || null, message });
      if (!result.ok) return setError(result.error);
      setDone(result.duplicate ? "You already reported this one; we are on it." : "Thanks. A teacher checks every report, and we fix the question for everyone.");
    });
  }

  return (
    <div className="mt-4 rounded-[var(--ac-radius-sm)] border p-3" style={{ borderColor: "var(--ac-line)" }}>
      <p className="text-sm font-bold" style={{ color: "var(--ac-ink)" }}>
        Report a mistake
      </p>
      <div className="mt-2 grid gap-2 sm:grid-cols-[auto_minmax(0,1fr)]">
        {parts.length > 1 && (
          <select
            aria-label="Which part"
            value={part}
            onChange={(e) => setPart(e.target.value)}
            className="h-10 rounded-[var(--ac-radius-sm)] border bg-[var(--ac-surface)] px-2 text-sm"
            style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)" }}
          >
            <option value="">Whole question</option>
            {parts.map((label) => (
              <option key={label} value={label}>
                Part ({label})
              </option>
            ))}
          </select>
        )}
        <textarea
          aria-label="What looks wrong"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          rows={2}
          maxLength={1000}
          placeholder="e.g. The answer to (b) should be −2, not 2."
          className="rounded-[var(--ac-radius-sm)] border bg-[var(--ac-surface)] px-3 py-2 text-sm"
          style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)" }}
        />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={send}
          disabled={pending || message.trim().length < 10}
          className="inline-flex h-10 items-center rounded-[var(--ac-radius-sm)] px-4 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-55"
          style={{ background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }}
        >
          {pending ? "Sending…" : "Send report"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="h-10 px-2 text-sm font-semibold" style={{ color: "var(--ac-ink-3)" }}>
          Cancel
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm font-medium" style={{ color: "var(--ac-danger)" }}>
          {error}
        </p>
      )}
    </div>
  );
}
