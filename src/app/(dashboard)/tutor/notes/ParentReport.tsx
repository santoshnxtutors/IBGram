"use client";

import { useState, useTransition } from "react";
import { FileText, Send } from "lucide-react";

import { EmptyInvite, InlineError, Section, tutorButton, tutorField } from "@/components/tutor";
import { AC_MENU, SearchSelect } from "@/components/ui/search-select";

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

  return (
    <Section label="Weekly parent report">
      <div className="tu-panel p-4 md:p-5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_180px_auto] sm:items-end">
          <div className="min-w-0">
            <label htmlFor="report-student" className="ac-section mb-1.5 block">
              Student
            </label>
            <SearchSelect
              id="report-student"
              label="Student"
              value={studentId}
              onChange={setStudentId}
              options={students.map((student) => ({ value: student.id, label: student.name }))}
              placeholder="Choose a student"
              searchPlaceholder={`Search ${students.length} student${students.length === 1 ? "" : "s"} by name`}
              {...tutorField()}
              menuClassName={AC_MENU}
            />
          </div>
          <div className="min-w-0">
            <label htmlFor="report-week" className="ac-section mb-1.5 block">
              Week beginning
            </label>
            <input
              id="report-week"
              type="date"
              value={weekStart}
              onChange={(event) => setWeekStart(event.target.value)}
              {...tutorField("tu-fig")}
            />
          </div>
          <button type="button" onClick={draft} disabled={pending} {...tutorButton("ghost", "min-h-11")}>
            <FileText className="size-4" aria-hidden /> {pending && !body ? "Building…" : "Build the draft"}
          </button>
        </div>

        {error && <InlineError className="mt-3">{error}</InlineError>}
        {sent && (
          <p role="status" className="mt-3 text-[14px] font-semibold" style={{ color: "var(--tu-money)" }}>
            {sent}
          </p>
        )}

        {body ? (
          <form action={send} className="mt-4 border-t pt-4" style={{ borderColor: "var(--ac-line)" }}>
            <label htmlFor="report-body" className="ac-section mb-1.5 block">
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
              {...tutorField("h-auto py-2.5 leading-relaxed")}
            />
            <p className="mt-1.5 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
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
          <p className="mt-3 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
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
