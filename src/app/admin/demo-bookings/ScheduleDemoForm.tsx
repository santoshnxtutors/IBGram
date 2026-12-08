"use client";

import { useState } from "react";
import { Panel } from "../_ui/page-shell";
import { MIN_REASON_LENGTH } from "../_ui/ReasonDialog";
import { SearchSelect } from "@/components/ui/search-select";

export type TutorOption = { id: string; displayName: string; hasLogin: boolean };
/** `email` arrives MASKED unless the viewer is an owner or a lead — it is only
 *  a disambiguating hint, and the form submits `id`. Do not reach for the raw
 *  address here: this list ships to the browser for everyone who can open the
 *  page, which is a lower bar than `pii.reveal`. */
export type StudentOption = { id: string; name: string; email: string };

/**
 * Admin-side scheduling: pairs a tutor with an existing or brand-new student.
 * A new student means minting a login, which needs `access.manage` and a
 * reason (POST /admin/api/demos refuses it otherwise), so without
 * `canCreateStudent` the form offers existing students only.
 */
export function ScheduleDemoForm({
  tutors,
  students,
  canCreateStudent,
}: {
  tutors: TutorOption[];
  students: StudentOption[];
  canCreateStudent: boolean;
}) {
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [tutorId, setTutorId] = useState("");
  const [studentId, setStudentId] = useState("");
  const [newStudentName, setNewStudentName] = useState("");
  const [newStudentEmail, setNewStudentEmail] = useState("");
  const [reason, setReason] = useState("");
  const [subject, setSubject] = useState("");
  const [scheduledAt, setScheduledAt] = useState("");
  const [durationMinutes, setDurationMinutes] = useState(45);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  /** The tutor the server said is full; "Schedule anyway" is offered for that one only. */
  const [fullTutorId, setFullTutorId] = useState("");

  const submit = async (confirmFull = false) => {
    setFullTutorId("");
    setError(null);
    setResult(null);
    setBusy(true);
    try {
      const res = await fetch("/admin/api/demos/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tutorId,
          subject,
          scheduledAt: new Date(scheduledAt).toISOString(),
          durationMinutes,
          confirmFull,
          ...(mode === "existing" ? { studentId } : { newStudentName, newStudentEmail, reason }),
        }),
      });
      const body = await res.json();
      if (body.confirm === "tutor-full") setFullTutorId(tutorId);
      if (!res.ok) throw new Error(body.error ?? "Could not schedule the demo.");

      const bits = [
        "on both timetables with its classroom",
        body.studentEmailed ? "student emailed" : "student email FAILED",
        body.tutorEmailed ? "tutor emailed" : "tutor email FAILED",
        body.chatOpened ? "chat opened" : "chat NOT opened",
      ];
      if (body.accountCreated) bits.push("new student account created, credentials sent");
      setResult(`Demo scheduled — ${bits.join(", ")}.`);
      setSubject("");
      setScheduledAt("");
      setNewStudentName("");
      setNewStudentEmail("");
      setReason("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not schedule the demo.");
    } finally {
      setBusy(false);
    }
  };

  // Focus is the azure token, not emerald-400: an off-palette Tailwind colour
  // here is what no-invisible-text.test.ts and tokens.test.ts scan for.
  const input =
    "h-9 w-full rounded-[var(--ac-radius-sm)] border border-[var(--ac-line)] bg-[var(--ac-surface)] px-3 text-[length:var(--ac-text-sm)] text-[var(--ac-ink)] outline-none focus:border-[var(--ac-azure-500)]";
  const menu = "border-[var(--ac-line)] bg-[var(--ac-surface)] text-[var(--ac-ink)]";
  const label = "ac-section mb-1 block";
  const bookable = tutors.filter((t) => t.hasLogin);
  const noLogin = tutors.length - bookable.length;
  const ready =
    tutorId &&
    subject &&
    scheduledAt &&
    (mode === "existing" ? studentId : newStudentName && newStudentEmail && reason.trim().length >= MIN_REASON_LENGTH);

  return (
    // z-30 stays: the tutor/student menus overlay the fields below them.
    <Panel className="relative z-30">
      <h2 className="ac-section mb-1">Schedule a demo</h2>
      <p className="mb-4 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
        Books the demo as confirmed and puts it on both timetables as a class with its own classroom, opens the
        student–tutor chat, and emails both sides the classroom link. A time that clashes with another class is refused.
      </p>

      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <label className={label}>Tutor</label>
          <SearchSelect
            name="tutorId"
            label="Tutor"
            value={tutorId}
            onChange={setTutorId}
            options={bookable.map((t) => ({ value: t.id, label: t.displayName }))}
            placeholder="Select a tutor…"
            searchPlaceholder={`Search ${bookable.length} tutors by name`}
            className={input}
            menuClassName={menu}
          />
          {noLogin > 0 && (
            <p className="mt-2 text-[length:var(--ac-text-micro)] text-[var(--ac-ink-3)]">
              {noLogin} tutor{noLogin === 1 ? "" : "s"} hidden — no login account yet. Create one from Tutor Applications.
            </p>
          )}
        </div>

        <div>
          <label className={label}>Student</label>
          {canCreateStudent && (
            <div className="mb-2 flex gap-3 text-[length:var(--ac-text-xs)] text-[var(--ac-ink-2)]">
              <label className="flex items-center gap-1.5">
                <input type="radio" checked={mode === "existing"} onChange={() => setMode("existing")} /> Existing
              </label>
              <label className="flex items-center gap-1.5">
                <input type="radio" checked={mode === "new"} onChange={() => setMode("new")} /> New
              </label>
            </div>
          )}
          {mode === "existing" ? (
            <SearchSelect
              name="studentId"
              label="Student"
              value={studentId}
              onChange={setStudentId}
              options={students.map((s) => ({ value: s.id, label: s.name, hint: s.email }))}
              placeholder="Select a student…"
              searchPlaceholder={`Search ${students.length} students by name or email`}
              className={input}
              menuClassName={menu}
            />
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              <input aria-label="New student's full name" value={newStudentName} onChange={(e) => setNewStudentName(e.target.value)} placeholder="Full name" className={input} />
              <input aria-label="New student's email" type="email" value={newStudentEmail} onChange={(e) => setNewStudentEmail(e.target.value)} placeholder="student@email.com" className={input} />
              <div className="sm:col-span-2">
                <label htmlFor="schedule-demo-reason" className={label}>
                  Why create a login? (at least {MIN_REASON_LENGTH} characters, kept on the audit trail)
                </label>
                <input
                  id="schedule-demo-reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Parent asked by phone; no account yet"
                  maxLength={500}
                  className={input}
                />
              </div>
            </div>
          )}
        </div>

        <div>
          <label className={label}>Subject</label>
          <input aria-label="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="IB Maths AA HL" className={input} />
        </div>

        <div className="grid grid-cols-[1fr_auto] gap-2">
          <div>
            <label className={label}>Date &amp; time</label>
            <input aria-label="Date & time" type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} className={input} />
          </div>
          <div>
            <label className={label}>Mins</label>
            <input aria-label="Mins"
              type="number"
              min={15}
              max={180}
              step={15}
              value={durationMinutes}
              onChange={(e) => setDurationMinutes(Number(e.target.value))}
              className={`${input} w-20`}
            />
          </div>
        </div>
      </div>

      {/* Announced, like every other outcome in the console: both of these
          swapped in silently, so a screen reader was told nothing at all about
          whether the demo was booked. */}
      {error && (
        <p role="alert" className="mt-3 text-[length:var(--ac-text-sm)] text-[var(--ac-danger)]">
          {error}
        </p>
      )}
      {result && (
        <p role="status" className="mt-3 text-[length:var(--ac-text-sm)] text-[var(--ac-ok)]">
          {result}
        </p>
      )}

      <button
        disabled={busy || !ready}
        onClick={() => submit()}
        className="mt-4 h-9 rounded-[var(--ac-radius-sm)] bg-[var(--ac-navy-500)] px-4 text-[length:var(--ac-text-xs)] font-bold text-white hover:bg-[var(--ac-navy-700)] disabled:opacity-40"
      >
        {busy ? "Scheduling…" : "Schedule demo"}
      </button>
      {fullTutorId !== "" && fullTutorId === tutorId && (
        <button
          type="button"
          disabled={busy || !ready}
          onClick={() => submit(true)}
          className="ml-2 mt-4 h-9 rounded-[var(--ac-radius-sm)] border border-[var(--ac-line)] px-4 text-[length:var(--ac-text-xs)] font-bold text-[var(--ac-ink)] disabled:opacity-40"
        >
          Schedule anyway
        </button>
      )}

      {mode === "new" && (
        <p className="mt-2 text-[length:var(--ac-text-micro)] text-[var(--ac-ink-3)]">
          A new student gets an account created automatically and their login details included in the email.
        </p>
      )}
    </Panel>
  );
}
