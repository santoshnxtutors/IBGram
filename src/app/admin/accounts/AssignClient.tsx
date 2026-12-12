"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState, useTransition } from "react";

import {
  MIN_NOTE_LENGTH,
  assignmentDraft,
  assignmentProblems,
  type AssignmentTutor,
} from "@/lib/admin/assignment";
import { PAID_PLANS } from "@/lib/booking/plans";
import { AC_MENU, SearchSelect } from "@/components/ui/search-select";

import { assignTutorAction } from "./actions";

/**
 * Assign a tutor to a student, for a period.
 *
 * ## The rules run here as well as on the server
 *
 * Every refusal on screen comes from `assignmentProblems()` — the same pure
 * function the server action calls before it writes. Not a second, friendlier
 * copy of the rules in the form: the two would drift on the first change, and
 * the one that drifts is always the one the operator reads. The server still
 * re-runs them on its own data and its own clock, because a client is never
 * the boundary; this is a preview, not a gate.
 *
 * The price is the same story. `assignmentDraft` prices through `quotePlan()`
 * and `packageQuote()`, so the total shown before the click and the total
 * written on the row are produced by one call.
 *
 * ## What it does when something is missing
 *
 * A tutor with no hourly rate cannot be assigned, and the form says that in a
 * sentence naming the tutor — it does not quote zero, and it does not fall
 * back to an average. The dropdown marks those tutors "no rate set" so the
 * refusal is visible before anybody picks one.
 */

export type AssignPerson = { id: string; name: string; detail: string };
/**
 * A tutor in the dropdown. `hourlyRate` and `currency` are finance
 * (`money.rates`) and absent for a viewer without it; `rated` — whether a rate
 * is set at all — is a status, not an amount, and is always there so "no rate
 * set" can still be said before anybody picks one.
 */
export type AssignTutorOption = Omit<AssignmentTutor, "hourlyRate" | "currency"> & {
  detail: string;
  rated: boolean;
  hourlyRate?: string | null;
  currency?: string;
};

/** 44px minimum, so every control is a real tap target on a phone. */
const field =
  "min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)]";
const fieldStyle = {
  borderColor: "var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
} as const;
/** A native <select> inherits `color` into its options; an inherited
 *  light-on-light pair once made every option invisible. */
const optionStyle = { background: "var(--ac-surface)", color: "var(--ac-ink)" } as const;
const labelClass = "ac-section mb-1 block";
const hint = "mt-1 text-[length:var(--ac-text-xs)]";
const primary =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-[var(--ac-radius-sm)] px-4 text-[length:var(--ac-text-sm)] font-semibold transition-colors disabled:opacity-50";
const primaryStyle = { background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" } as const;

const CUSTOM = "custom";

/** The line under the tutor's name in the picker: rate, and why they may not be assignable. */
function tutorHint(tutor: AssignTutorOption): string | undefined {
  const bits: string[] = [];
  if (!tutor.rated) bits.push("no rate set");
  else if (tutor.hourlyRate) bits.push(`${tutor.currency} ${tutor.hourlyRate}/session`);
  if (tutor.status !== "active") bits.push(tutor.status);
  else if (!tutor.approved) bits.push("not approved");
  return bits.join(" — ") || undefined;
}

export function AssignClient({
  students,
  tutors,
  studentId,
  assignedById,
  today,
  nowIso,
  rates,
}: {
  students: AssignPerson[];
  tutors: AssignTutorOption[];
  /**
   * Whether this viewer holds `money.rates`. Without it there is no rate
   * override and no price panel: the assignment is made at the tutor's own
   * rate, which the server prices.
   */
  rates: boolean;
  /** The student whose assignments the page is showing, from `?student=`. */
  studentId: string;
  /** The signed-in operator. The server re-reads its own and never trusts this. */
  assignedById: string;
  /** `YYYY-MM-DD` for today, from the server — never `new Date()` in here. */
  today: string;
  /** The same instant as an ISO string, so the preview has a clock. */
  nowIso: string;
}) {
  const router = useRouter();
  const search = useSearchParams();
  const [pending, startTransition] = useTransition();

  const [tutorId, setTutorId] = useState("");
  const [planId, setPlanId] = useState<string>(PAID_PLANS.find((plan) => plan.sessions > 1)?.id ?? CUSTOM);
  const [sessions, setSessions] = useState("8");
  const [validDays, setValidDays] = useState("90");
  const [rateOverride, setRateOverride] = useState("");
  const [subject, setSubject] = useState("");
  const [startsAt, setStartsAt] = useState(today);
  const [note, setNote] = useState("");
  const [result, setResult] = useState<
    { ok: true; message: string } | { ok: false; error: string; problems: string[]; confirm?: "tutor-full" } | null
  >(null);

  const student = students.find((person) => person.id === studentId) ?? null;
  const option = tutors.find((entry) => entry.id === tutorId) ?? null;
  /**
   * The tutor as the shared rules take it. Without `money.rates` the real rate
   * never reaches this page, so a tutor who has one is checked against a
   * stand-in — every other rule still runs, and nothing priced from it is
   * shown. The server re-runs the rules on the real rate before it writes.
   */
  const tutor: AssignmentTutor | null = useMemo(
    () =>
      option && {
        ...option,
        hourlyRate: rates ? (option.hourlyRate ?? null) : option.rated ? "1" : null,
        currency: option.currency ?? "INR",
      },
    [option, rates],
  );
  const custom = planId === CUSTOM;

  /**
   * The draft, priced by the contract. Rebuilt on every keystroke because it
   * is pure arithmetic over a handful of fields, and a preview that lags
   * behind the form is a preview nobody trusts.
   */
  const draft = useMemo(
    () =>
      assignmentDraft({
        student: student ? { id: student.id, name: student.name } : null,
        tutor,
        subject,
        planId: custom ? null : planId,
        sessions: custom ? sessions : null,
        validDays: custom ? validDays : null,
        ratePerSession: rateOverride || null,
        startsAt: new Date(startsAt),
        assignedById,
        assignedAt: new Date(nowIso),
        assignmentNote: note,
      }),
    [
      student,
      tutor,
      subject,
      custom,
      planId,
      sessions,
      validDays,
      rateOverride,
      startsAt,
      assignedById,
      nowIso,
      note,
    ],
  );

  const problems = useMemo(() => assignmentProblems(draft), [draft]);

  function chooseStudent(next: string) {
    const params = new URLSearchParams(search.toString());
    if (next) params.set("student", next);
    else params.delete("student");
    // A different student is a different result set, so page 7 of the old one
    // is meaningless.
    params.delete("page");
    setResult(null);
    startTransition(() => router.replace(`/admin/accounts?${params.toString()}#assign`));
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    record(false);
  }

  /** `confirmFull`: the operator has seen that the tutor marked themselves full. */
  function record(confirmFull: boolean) {
    setResult(null);

    const form = new FormData();
    form.set("studentId", studentId);
    form.set("tutorId", tutorId);
    form.set("subject", subject);
    form.set("planId", custom ? "" : planId);
    form.set("sessions", custom ? sessions : "");
    form.set("validDays", custom ? validDays : "");
    if (rates) form.set("ratePerSession", rateOverride);
    form.set("startsAt", startsAt);
    form.set("assignmentNote", note);
    if (confirmFull) form.set("confirmFull", "1");

    startTransition(async () => {
      const answer = await assignTutorAction(form);
      if (answer.ok) {
        setResult({ ok: true, message: answer.message });
        setNote("");
        setSubject("");
        setRateOverride("");
        router.refresh();
      } else {
        setResult({ ok: false, error: answer.error, problems: answer.problems, confirm: answer.confirm });
      }
    });
  }

  const money = draft.quote;

  return (
    <section
      id="assign"
      className="mt-6 rounded-[var(--ac-radius)] border p-4"
      style={{ background: "var(--ac-surface)", borderColor: "var(--ac-line)" }}
    >
      <h2 className="text-[length:var(--ac-text-lg)] font-semibold" style={{ color: "var(--ac-ink)" }}>
        Assign a tutor to a student
      </h2>
      <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
        Records the tutor, the subject, how many sessions, at what rate and until when — and opens
        their permanent chat. No money is taken here; the rate is what the assignment is invoiced at
        later.
      </p>

      <form onSubmit={submit} className="mt-4 grid gap-4 sm:grid-cols-2">
        <div className="min-w-0">
          <label className={labelClass} htmlFor="assign-student">
            Student *
          </label>
          <SearchSelect
            id="assign-student"
            label="Student"
            value={studentId}
            onChange={chooseStudent}
            options={students.map((person) => ({ value: person.id, label: person.name, hint: person.detail }))}
            placeholder="Choose a student"
            searchPlaceholder={`Search ${students.length} students by name or email`}
            className={field}
            style={fieldStyle}
            menuClassName={AC_MENU}
          />
          <p className={hint} style={{ color: "var(--ac-ink-3)" }}>
            Their current assignments appear below once you choose.
          </p>
        </div>

        <div className="min-w-0">
          <label className={labelClass} htmlFor="assign-tutor">
            Tutor *
          </label>
          <SearchSelect
            id="assign-tutor"
            label="Tutor"
            value={tutorId}
            onChange={setTutorId}
            options={tutors.map((option) => ({ value: option.id, label: option.name, hint: tutorHint(option) }))}
            placeholder="Choose a tutor"
            searchPlaceholder={`Search ${tutors.length} tutors by name`}
            className={field}
            style={fieldStyle}
            menuClassName={AC_MENU}
          />
          <p className={hint} style={{ color: "var(--ac-ink-3)" }}>
            The rate comes from the tutor&apos;s own profile. A tutor with no rate cannot be
            assigned.
          </p>
        </div>

        <div className="min-w-0">
          <label className={labelClass} htmlFor="assign-plan">
            Shape *
          </label>
          <select
            id="assign-plan"
            className={field}
            style={fieldStyle}
            value={planId}
            onChange={(event) => setPlanId(event.target.value)}
          >
            {PAID_PLANS.map((plan) => (
              <option style={optionStyle} key={plan.id} value={plan.id}>
                {plan.name} — {plan.validDays} days
              </option>
            ))}
            <option style={optionStyle} value={CUSTOM}>
              Custom — my own session count and validity
            </option>
          </select>
          <p className={hint} style={{ color: "var(--ac-ink-3)" }}>
            {custom
              ? "Your own session count and validity."
              : (PAID_PLANS.find((plan) => plan.id === planId)?.summary ?? "")}
          </p>
        </div>

        <div className="min-w-0">
          <label className={labelClass} htmlFor="assign-subject">
            Subject
          </label>
          <input
            id="assign-subject"
            className={field}
            style={fieldStyle}
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            placeholder="Maths AA HL"
          />
        </div>

        {custom && (
          <>
            <div className="min-w-0">
              <label className={labelClass} htmlFor="assign-sessions">
                Sessions *
              </label>
              <input
                id="assign-sessions"
                className={field}
                style={fieldStyle}
                inputMode="numeric"
                value={sessions}
                onChange={(event) => setSessions(event.target.value)}
              />
            </div>
            <div className="min-w-0">
              <label className={labelClass} htmlFor="assign-valid-days">
                Usable for (days) *
              </label>
              <input
                id="assign-valid-days"
                className={field}
                style={fieldStyle}
                inputMode="numeric"
                value={validDays}
                onChange={(event) => setValidDays(event.target.value)}
              />
            </div>
          </>
        )}

        <div className="min-w-0">
          <label className={labelClass} htmlFor="assign-starts">
            Starts *
          </label>
          <input
            id="assign-starts"
            className={field}
            style={fieldStyle}
            type="date"
            value={startsAt}
            onChange={(event) => setStartsAt(event.target.value)}
          />
        </div>

        {rates && (
          <div className="min-w-0">
            <label className={labelClass} htmlFor="assign-rate">
              Rate per session (override)
            </label>
            <input
              id="assign-rate"
              className={field}
              style={fieldStyle}
              inputMode="decimal"
              value={rateOverride}
              onChange={(event) => setRateOverride(event.target.value)}
              placeholder={tutor?.hourlyRate ?? "the tutor's own rate"}
            />
            <p className={hint} style={{ color: "var(--ac-ink-3)" }}>
              Leave blank to use the tutor&apos;s own rate.
            </p>
          </div>
        )}

        <div className="min-w-0 sm:col-span-2">
          <label className={labelClass} htmlFor="assign-note">
            Why this assignment? *
          </label>
          <textarea
            id="assign-note"
            className={`${field} py-2`}
            style={fieldStyle}
            rows={2}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="Parent asked for weekly Maths support before the May mocks."
          />
          <p className={hint} style={{ color: "var(--ac-ink-3)" }}>
            At least {MIN_NOTE_LENGTH} characters. Stored on the assignment and on the audit trail —
            an assignment nobody can explain later is one nobody can defend.
          </p>
        </div>

        {/* The quote, or an honest absence. Never a zero. Finance only: without
            money.rates there is no price panel at all. */}
        {rates && (
          <div
            className="min-w-0 rounded-[var(--ac-radius-sm)] border p-3 sm:col-span-2"
            style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
          >
            {money ? (
              <dl className="grid gap-2 text-[length:var(--ac-text-sm)] sm:grid-cols-4">
                <div className="min-w-0">
                  <dt style={{ color: "var(--ac-ink-3)" }}>Sessions</dt>
                  <dd className="ac-data" style={{ color: "var(--ac-ink)" }}>
                    {draft.row.sessionsTotal}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt style={{ color: "var(--ac-ink-3)" }}>Per session</dt>
                  <dd className="ac-data truncate" style={{ color: "var(--ac-ink)" }}>
                    {draft.row.currency} {draft.row.ratePerSession}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt style={{ color: "var(--ac-ink-3)" }}>Value</dt>
                  <dd className="ac-data truncate" style={{ color: "var(--ac-ink)" }}>
                    {money.currency} {money.total}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt style={{ color: "var(--ac-ink-3)" }}>Usable until</dt>
                  <dd className="ac-data" style={{ color: "var(--ac-ink)" }}>
                    {draft.row.expiresAt ? draft.row.expiresAt.toISOString().slice(0, 10) : "—"}
                  </dd>
                </div>
                {money.applied.length > 0 && (
                  <div className="min-w-0 sm:col-span-4">
                    <dt style={{ color: "var(--ac-ink-3)" }}>Discount</dt>
                    <dd className="truncate" style={{ color: "var(--ac-ink-2)" }}>
                      −{money.currency} {money.discount} ({money.applied.map((line) => line.label).join(", ")})
                    </dd>
                  </div>
                )}
              </dl>
            ) : (
              <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                No value to show yet — finish the fields above and the price appears here, worked out
                from the tutor&apos;s own rate.
              </p>
            )}
          </div>
        )}

        {/* Colour never carries the meaning on its own: the heading says
            "cannot be recorded yet" and every line is a sentence. */}
        {problems.length > 0 && (
          <div
            className="min-w-0 rounded-[var(--ac-radius-sm)] border px-3 py-2 sm:col-span-2"
            style={{ borderColor: "var(--ac-warn)", background: "var(--ac-warn-50)" }}
          >
            <p className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-warn)" }}>
              Not ready to record — {problems.length} thing{problems.length === 1 ? "" : "s"} to fix
            </p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
              {problems.map((line) => (
                <li className="min-w-0" key={line}>
                  {line}
                </li>
              ))}
            </ul>
          </div>
        )}

        {result && !result.ok && (
          <div
            role="alert"
            className="min-w-0 rounded-[var(--ac-radius-sm)] border px-3 py-2 sm:col-span-2"
            style={{ borderColor: "var(--ac-danger)", background: "var(--ac-danger-50)" }}
          >
            <p className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-danger)" }}>
              Refused — {result.error}
            </p>
            {result.confirm === "tutor-full" && (
              <button type="button" className={`${primary} mt-2`} style={primaryStyle} disabled={pending} onClick={() => record(true)}>
                Assign anyway
              </button>
            )}
            {result.problems.length > 1 && (
              <ul className="mt-1 list-disc space-y-1 pl-5 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                {result.problems.map((line) => (
                  <li className="min-w-0" key={line}>
                    {line}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {result?.ok && (
          <p
            className="min-w-0 rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] sm:col-span-2"
            style={{ borderColor: "var(--ac-green-600)", background: "var(--ac-ok-50)", color: "var(--ac-ok)" }}
          >
            Assigned. {result.message}
          </p>
        )}

        <div className="sm:col-span-2">
          <button
            type="submit"
            disabled={pending || problems.length > 0}
            className={primary}
            style={primaryStyle}
          >
            {pending ? "Recording…" : "Record this assignment"}
          </button>
        </div>
      </form>
    </section>
  );
}
