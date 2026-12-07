"use client";

import { useState, useTransition } from "react";
import { Send, Sparkles } from "lucide-react";

import { EmptyInvite, InlineError, Section, tutorButton } from "@/components/tutor";

import { draftParentReportAction, sendParentReportAction } from "../_lib/t3-actions";

/**
 * The weekly report, generated and then edited.
 *
 * Generated FIRST and edited after, not composed from nothing: a tutor facing
 * an empty box at the end of a week writes no report, and a report nobody
 * sends is worth less than a rough one that goes out. The draft is built by
 * `buildParentReport` from the marks and the notes that already exist, so
 * nothing is typed twice.
 *
 * The draft is built from named fields only and the private note is not among
 * them — not filtered out of the body, never loaded into it. The test for that
 * is in `t3-rules.test.ts`.
 */
export function ParentReport({ students }: { students: Array<{ id: string; name: string }> }) {
  const [pending, start] = useTransition();
  const [studentId, setStudentId] = useState(students[0]?.id ?? "");
  const [weekStart, setWeekStart] = useState(() => mondayOf(new Date()));
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  if (students.length === 0) {
    return (
      <Section label="Weekly parent report">
        <EmptyInvite title="No students to report on yet">
          Once you have taught somebody, their week can be written up here from your marks and your notes — and edited
          before it goes anywhere.
        </EmptyInvite>
      </Section>
    );
  }

  function draft() {
    setError(null);
    setSent(null);
    start(async () => {
      const form = new FormData();
      form.set("studentId", studentId);
      form.set("weekStart", weekStart);
      const result = await draftParentReportAction(form);
      if (result.ok) setBody(result.body);
      else setError(result.error);
    });
  }

  function send(formData: FormData) {
    setError(null);
    setSent(null);
    start(async () => {
      formData.set("studentId", studentId);
      const result = await sendParentReportAction(formData);
      if (result.ok) {
        setSent(result.message);
        setBody("");
      } else setError(result.error);
    });
  }

  const field = "min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-2.5 text-[length:var(--ac-text-sm)]";
  const fieldStyle = { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" };

  return (
    <Section label="Weekly parent report">
      <div className="rounded-[var(--ac-radius)] border p-3" style={{ borderColor: "var(--ac-line)" }}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_180px_auto] sm:items-end">
          <div className="min-w-0">
            <label htmlFor="report-student" className="ac-section mb-1 block">
              Student
            </label>
            <select
              id="report-student"
              value={studentId}
              onChange={(event) => setStudentId(event.target.value)}
              className={field}
              style={fieldStyle}
            >
              {students.map((student) => (
                <option key={student.id} value={student.id}>
                  {student.name}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <label htmlFor="report-week" className="ac-section mb-1 block">
              Week beginning
            </label>
            <input
              id="report-week"
              type="date"
              value={weekStart}
              onChange={(event) => setWeekStart(event.target.value)}
              className={field}
              style={fieldStyle}
            />
          </div>
          <button type="button" onClick={draft} disabled={pending} {...tutorButton("ghost", "min-h-11")}>
            <Sparkles className="size-4" aria-hidden /> {pending && !body ? "Building…" : "Build the draft"}
          </button>
        </div>

        {error && <InlineError className="mt-3">{error}</InlineError>}
        {sent && (
          <p role="status" className="mt-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ok)" }}>
            {sent}
          </p>
        )}

        {body ? (
          <form action={send} className="mt-3">
            <label htmlFor="report-body" className="ac-section mb-1 block">
              Edit before you send — this is what the family reads
            </label>
            <textarea
              id="report-body"
              name="body"
              required
              minLength={20}
              maxLength={6000}
              rows={12}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              className="w-full rounded-[var(--ac-radius-sm)] border px-2.5 py-2 font-[var(--ac-font-data)] text-[length:var(--ac-text-sm)]"
              style={fieldStyle}
            />
            <p className="mt-1.5 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              Built from the attendance you marked and the notes you wrote. Your private notes are not in it and cannot
              be.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="submit" disabled={pending} {...tutorButton("primary")}>
                <Send className="size-4" aria-hidden /> {pending ? "Sending…" : "Send to the family"}
              </button>
              <button type="button" onClick={() => setBody("")} disabled={pending} {...tutorButton()}>
                Discard
              </button>
            </div>
          </form>
        ) : (
          <p className="mt-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
            Pick a student and a week, and the report writes itself from what you have already recorded. Nothing is
            sent until you have read it.
          </p>
        )}
      </div>
    </Section>
  );
}

/** The Monday on or before a date, as `YYYY-MM-DD`. */
function mondayOf(date: Date): string {
  const utc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const back = (new Date(utc).getUTCDay() + 6) % 7;
  return new Date(utc - back * 86_400_000).toISOString().slice(0, 10);
}
