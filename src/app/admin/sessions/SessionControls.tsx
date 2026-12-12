"use client";

import { useState, useTransition } from "react";
import Link from "next/link";

import { AC_MENU, SearchSelect } from "@/components/ui/search-select";
import { ATTENDANCE_LABELS, ATTENDANCE_STATUSES } from "@/lib/sessions/attendance";

import {
  cancelSessionAction,
  createSessionAction,
  markAttendanceAction,
  planPackageScheduleAction,
  quoteCancellationAction,
  rescheduleSessionAction,
  schedulePackageAction,
} from "../_lib/session-actions";
import {
  CANCELLATION_REASONS,
  CANCELLATION_REASON_LABELS,
  SESSION_STATUSES,
  SESSION_STATUS_LABELS,
  type PackagePlan,
  type PersonPick,
  type QuotedCancellation,
  type SessionActionResult,
  type SessionFilters,
} from "../_lib/sessions-shared";

/**
 * The controls for the teaching surfaces.
 *
 * One client file for `/admin/sessions`, `/admin/sessions/[id]` and
 * `/admin/attendance`, because the filter bar is a plain GET form that happens
 * to sit next to three buttons that are not — three files would say the same
 * thing three times.
 *
 * ## Two import rules, both load-bearing
 *
 * Values come from `../_lib/sessions-shared` (no `server-only`) and from
 * `@/lib/sessions/*` (pure, no Prisma). NOT from `../_lib/sessions`, which
 * begins with `import "server-only"`: a value import from there pulls
 * `server-only` into the browser bundle, webpack refuses the module, and
 * **every page under `/admin` returns HTTP 500** because they share one
 * compilation. That shipped once already.
 *
 * The server actions are the exception and the normal pattern: Next replaces
 * a `"use server"` import with an RPC stub, so nothing they import reaches the
 * browser.
 *
 * Every action returns `{ ok }` or `{ error }`, so a refusal ("that class is
 * already cancelled", "the tutor is already teaching then") lands in the row
 * rather than arriving as an opaque server-action digest.
 */

const CONTROL: React.CSSProperties = {
  height: "26px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink-2)",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  padding: "0 8px",
  cursor: "pointer",
};

const FIELD: React.CSSProperties = {
  height: "32px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-xs)",
  padding: "0 8px",
  minWidth: "9rem",
};

const PANEL: React.CSSProperties = {
  marginBottom: "16px",
  padding: "12px",
  borderRadius: "var(--ac-radius)",
  border: "1px solid var(--ac-line)",
  background: "var(--ac-surface-2)",
};

const LABEL: React.CSSProperties = {
  display: "inline-flex",
  flexDirection: "column",
  gap: "3px",
  fontSize: "var(--ac-text-xs)",
  color: "var(--ac-ink-2)",
};

/** People as picker options. A searchable picker, not a <select>: the tutor list runs past a hundred. */
const picks = (people: PersonPick[]) => people.map((person) => ({ value: person.id, label: person.name }));

function Result({ result }: { result: SessionActionResult | null }) {
  if (!result) return null;
  return (
    <span
      role="status"
      style={{
        fontSize: "var(--ac-text-xs)",
        color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
      }}
    >
      {result.ok ? result.message : result.error}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Filters                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Tutor, student, status and a date range — as GET params.
 *
 * A plain `method="get"` form, so it works with JavaScript off and a filtered
 * calendar stays a URL you can paste to a colleague. `<input type="date">`
 * rather than a picker library: the platform already has one, it is
 * keyboard-accessible, and it costs nothing to ship.
 */
export function SessionFilterBar({
  basePath,
  filters,
  tutors,
  students,
}: {
  basePath: string;
  filters: SessionFilters;
  tutors: PersonPick[];
  students: PersonPick[];
}) {
  const active =
    filters.tutorId || filters.studentId || filters.status || filters.from || filters.to;

  return (
    <form
      method="get"
      action={basePath}
      style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}
    >
      <SearchSelect
        name="tutor"
        label="Tutor"
        defaultValue={filters.tutorId}
        options={[{ value: "", label: "Every tutor", pinned: true }, ...picks(tutors)]}
        placeholder="Every tutor"
        searchPlaceholder={`Search ${tutors.length} tutors by name`}
        className="w-full"
        style={FIELD}
        menuClassName={AC_MENU}
      />

      <SearchSelect
        name="student"
        label="Student"
        defaultValue={filters.studentId}
        options={[{ value: "", label: "Every student", pinned: true }, ...picks(students)]}
        placeholder="Every student"
        searchPlaceholder={`Search ${students.length} students by name`}
        className="w-full"
        style={FIELD}
        menuClassName={AC_MENU}
      />

      <select name="status" defaultValue={filters.status ?? ""} aria-label="Status" style={FIELD}>
        <option value="">Any status</option>
        {SESSION_STATUSES.map((status) => (
          <option key={status} value={status}>
            {SESSION_STATUS_LABELS[status]}
          </option>
        ))}
      </select>

      <label style={LABEL}>
        From
        <input type="date" name="from" defaultValue={filters.from} style={FIELD} />
      </label>
      <label style={LABEL}>
        To
        <input type="date" name="to" defaultValue={filters.to} style={FIELD} />
      </label>

      <button type="submit" style={{ ...CONTROL, height: "32px" }}>
        Apply
      </button>
      {active ? (
        <Link href={basePath} style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}>
          Clear
        </Link>
      ) : null}
    </form>
  );
}

/* -------------------------------------------------------------------------- */
/* Book a class                                                               */
/* -------------------------------------------------------------------------- */

/**
 * The booking form.
 *
 * The timezone field is not decoration: the typed time is a wall clock, and
 * the server needs to know whose wall it is before it can store a UTC instant.
 * It defaults to the tutor's declared zone and says so, because "16:00" typed
 * by an operator in Delhi for a tutor in Delhi and a family in Dubai is one
 * instant and three different clock readings.
 */
export function SessionCreateForm({
  tutors,
  students,
  defaultZone,
}: {
  tutors: PersonPick[];
  students: PersonPick[];
  defaultZone: string;
}) {
  const [result, setResult] = useState<SessionActionResult | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  return (
    <div style={PANEL}>
      <button type="button" style={{ ...CONTROL, height: "30px" }} onClick={() => setOpen(!open)}>
        {open ? "Close" : "Book a class"}
      </button>

      {open ? (
        <form
          action={(form) => {
            // The picker posts a hidden input, which `required` cannot guard.
            if (!form.get("tutorId")) return setResult({ ok: false, error: "Pick a tutor." });
            startTransition(async () => setResult(await createSessionAction(form)));
          }}
          style={{ marginTop: "10px", display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "flex-end" }}
        >
          <div style={LABEL}>
            Tutor
            <SearchSelect
              name="tutorId"
              label="Tutor"
              options={picks(tutors)}
              placeholder="Pick a tutor"
              searchPlaceholder={`Search ${tutors.length} tutors by name`}
              className="w-full"
              style={FIELD}
              menuClassName={AC_MENU}
            />
          </div>

          <div style={LABEL}>
            Student
            <SearchSelect
              name="studentId"
              label="Student"
              options={[{ value: "", label: "No student yet", pinned: true }, ...picks(students)]}
              placeholder="No student yet"
              searchPlaceholder={`Search ${students.length} students by name`}
              className="w-full"
              style={FIELD}
              menuClassName={AC_MENU}
            />
          </div>

          <label style={LABEL}>
            Subject
            <input type="text" name="subject" required style={FIELD} />
          </label>

          <label style={LABEL}>
            Date
            <input type="date" name="date" required style={FIELD} />
          </label>

          <label style={LABEL}>
            Time
            <input type="time" name="time" required style={FIELD} />
          </label>

          <label style={LABEL}>
            That time is in
            <input type="text" name="timezone" defaultValue={defaultZone} required style={FIELD} />
          </label>

          <label style={LABEL}>
            Minutes
            <input type="number" name="durationMinutes" defaultValue={60} min={15} max={480} style={FIELD} />
          </label>

          <label style={LABEL}>
            Mode
            <select name="mode" defaultValue="online" style={FIELD}>
              <option value="online">Online</option>
              <option value="in-person">In person</option>
            </select>
          </label>

          <label style={LABEL}>
            Package id (optional)
            <input type="text" name="packageId" style={FIELD} />
          </label>

          <label style={LABEL}>
            External link (only if this class is not in the IBGram classroom)
            <input type="url" name="meetLink" style={{ ...FIELD, minWidth: "14rem" }} />
          </label>

          <label style={LABEL}>
            Note (optional)
            <input type="text" name="reason" style={{ ...FIELD, minWidth: "14rem" }} />
          </label>

          <button type="submit" style={{ ...CONTROL, height: "32px" }} disabled={pending}>
            Book
          </button>
          <Result result={result} />
        </form>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Bulk-schedule a package                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Turn a paid package into a calendar: preview, then book.
 *
 * Two steps, like the cancellation. The preview shows every proposed class in
 * BOTH clocks and says how many it could not place; the confirm sends the
 * exact instants back, so what gets booked is what the operator read — not a
 * fresh plan that quietly moved a class they had already told a parent about.
 */
export function PackageScheduler() {
  const [plan, setPlan] = useState<PackagePlan | null>(null);
  const [result, setResult] = useState<SessionActionResult | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  return (
    <div style={PANEL}>
      <button type="button" style={{ ...CONTROL, height: "30px" }} onClick={() => setOpen(!open)}>
        {open ? "Close" : "Schedule a paid package"}
      </button>

      {open ? (
        <>
          <form
            action={(form) =>
              startTransition(async () => {
                const drawn = await planPackageScheduleAction(form);
                if (drawn.ok) {
                  setPlan(drawn.plan);
                  setResult(null);
                } else {
                  setPlan(null);
                  setResult({ ok: false, error: drawn.error });
                }
              })
            }
            style={{ marginTop: "10px", display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "flex-end" }}
          >
            <label style={LABEL}>
              Package id
              <input type="text" name="packageId" required style={{ ...FIELD, minWidth: "14rem" }} />
            </label>
            <label style={LABEL}>
              Start looking from
              <input type="date" name="from" style={FIELD} />
            </label>
            <label style={LABEL}>
              Minutes per class
              <input type="number" name="durationMinutes" defaultValue={60} min={15} max={480} style={FIELD} />
            </label>
            <button type="submit" style={{ ...CONTROL, height: "32px" }} disabled={pending}>
              Draw the schedule
            </button>
          </form>

          {plan ? (
            <div style={{ marginTop: "10px" }}>
              <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                {plan.instants.length} class{plan.instants.length === 1 ? "" : "es"} for {plan.subject} with{" "}
                {plan.tutorName}
                {plan.endsAt ? `, running to ${plan.endsAt.slice(0, 10)}` : ""}.
              </p>
              {plan.unplaced > 0 ? (
                <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-warn)" }}>
                  {plan.unplaced} could not be placed. {plan.note ?? ""}
                </p>
              ) : null}
              <ul style={{ marginTop: "6px", display: "flex", flexDirection: "column", gap: "2px" }}>
                {plan.lines.map((line, index) => (
                  <li
                    key={plan.instants[index]}
                    className="ac-num"
                    style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}
                  >
                    {line}
                  </li>
                ))}
              </ul>

              {plan.instants.length > 0 ? (
                <form
                  action={(form) =>
                    startTransition(async () => {
                      const booked = await schedulePackageAction(form);
                      setResult(booked);
                      if (booked.ok) setPlan(null);
                    })
                  }
                  style={{ marginTop: "8px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}
                >
                  <input type="hidden" name="packageId" value={plan.packageId} />
                  {/* The exact instants that are on screen. Booking anything
                      else would be booking something nobody approved. */}
                  <input type="hidden" name="instants" value={plan.instants.join(",")} />
                  <input type="hidden" name="durationMinutes" value={plan.durationMinutes} />
                  <input
                    type="text"
                    name="reason"
                    required
                    minLength={8}
                    placeholder="Reason for the audit row"
                    aria-label="Reason"
                    style={{ ...FIELD, minWidth: "14rem" }}
                  />
                  <button type="submit" style={{ ...CONTROL, height: "32px" }} disabled={pending}>
                    Book all {plan.instants.length}
                  </button>
                </form>
              ) : null}
            </div>
          ) : null}

          <div style={{ marginTop: "8px" }}>
            <Result result={result} />
          </div>
        </>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Row actions                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Reschedule, cancel and mark a no-show, on one row.
 *
 * ## The cancellation is two steps on purpose
 *
 * "Cancel" asks the server for a quote and shows the fee; a second click
 * confirms it. The quote carries the instant it was computed at and the
 * confirm sends that instant back, so `quoteCancellation` is called twice with
 * the SAME `now` and cannot produce two different figures because a clock
 * ticked past the 24-hour boundary between the two clicks. The plan's test is
 * "the figure shown matches the figure charged"; this is what makes it true
 * rather than usually true.
 *
 * Without `money.rates` (`seesFees` false) there is no quote: the server
 * refuses one, because the quote IS the fee. "Cancel" opens the confirm
 * straight away and sends only the class, who cancelled and the reason; the
 * server prices it itself and never says the figure back.
 */
export function SessionRowActions({
  sessionId,
  status,
  tutorZone,
  mayManage,
  seesFees,
  href,
}: {
  sessionId: string;
  status: string;
  tutorZone: string;
  mayManage: boolean;
  seesFees: boolean;
  href: string;
}) {
  const [result, setResult] = useState<SessionActionResult | null>(null);
  const [quote, setQuote] = useState<QuotedCancellation | null>(null);
  // The unquoted confirm, for staff who cannot be shown a fee.
  const [confirming, setConfirming] = useState(false);
  const [cancelledBy, setCancelledBy] = useState<string>("student");
  const [moving, setMoving] = useState(false);
  const [pending, startTransition] = useTransition();

  const open = status === "scheduled";

  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
      <Link href={href} style={{ ...CONTROL, display: "inline-flex", alignItems: "center" }}>
        Open
      </Link>

      {mayManage && open ? (
        <>
          <button type="button" style={CONTROL} onClick={() => setMoving(!moving)}>
            {moving ? "Keep time" : "Reschedule"}
          </button>

          <select
            aria-label="Who cancelled"
            value={cancelledBy}
            onChange={(event) => {
              setCancelledBy(event.target.value);
              // A new reason means a new fee. Dropping the stale quote is what
              // stops "the family cancelled" being charged at the no-show rate.
              setQuote(null);
            }}
            style={{ ...FIELD, height: "26px", minWidth: "11rem" }}
          >
            {CANCELLATION_REASONS.map((reason) => (
              <option key={reason} value={reason}>
                {CANCELLATION_REASON_LABELS[reason]}
              </option>
            ))}
          </select>

          <button
            type="button"
            style={CONTROL}
            disabled={pending}
            onClick={() => {
              if (!seesFees) {
                setConfirming(true);
                setResult(null);
                return;
              }
              const form = new FormData();
              form.append("sessionId", sessionId);
              form.append("cancelledBy", cancelledBy);
              startTransition(async () => {
                const quoted = await quoteCancellationAction(form);
                if (quoted.ok) {
                  setQuote(quoted.quote);
                  setResult(null);
                } else {
                  setQuote(null);
                  setResult({ ok: false, error: quoted.error });
                }
              });
            }}
          >
            {seesFees
              ? cancelledBy === "no-show" ? "Quote no-show fee" : "Quote cancellation"
              : cancelledBy === "no-show" ? "Mark no-show" : "Cancel class"}
          </button>
        </>
      ) : null}

      {moving ? (
        <form
          action={(form) =>
            startTransition(async () => {
              const outcome = await rescheduleSessionAction(form);
              setResult(outcome);
              if (outcome.ok) setMoving(false);
            })
          }
          style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "4px" }}
        >
          <input type="hidden" name="sessionId" value={sessionId} />
          <input type="hidden" name="timezone" value={tutorZone} />
          <input type="date" name="date" required aria-label="New date" style={{ ...FIELD, height: "26px" }} />
          <input type="time" name="time" required aria-label="New time" style={{ ...FIELD, height: "26px" }} />
          <input
            type="text"
            name="reason"
            required
            minLength={8}
            placeholder="Why it is moving"
            aria-label="Reason"
            style={{ ...FIELD, height: "26px", minWidth: "12rem" }}
          />
          <button type="submit" style={CONTROL} disabled={pending}>
            Move ({tutorZone})
          </button>
        </form>
      ) : null}

      {quote || confirming ? (
        <form
          action={(form) =>
            startTransition(async () => {
              const outcome = await cancelSessionAction(form);
              setResult(outcome);
              if (outcome.ok) {
                setQuote(null);
                setConfirming(false);
              }
            })
          }
          style={{
            display: "inline-flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "4px",
            padding: "4px 6px",
            borderRadius: "var(--ac-radius-sm)",
            border: `1px solid ${!quote ? "var(--ac-line-strong)" : quote.waived ? "var(--ac-green-600)" : "var(--ac-orange-500)"}`,
            background: !quote ? "var(--ac-surface)" : quote.waived ? "var(--ac-ok-50)" : "var(--ac-warn-50)",
          }}
        >
          <input type="hidden" name="sessionId" value={quote?.sessionId ?? sessionId} />
          <input type="hidden" name="cancelledBy" value={quote?.reason ?? cancelledBy} />
          {quote ? (
            <>
              {/* The instant and the figure the operator is looking at, sent back
                  so the charge is computed from the same two inputs. */}
              <input type="hidden" name="quotedAt" value={quote.quotedAt} />
              <input type="hidden" name="fee" value={quote.fee} />

              <span
                style={{
                  fontSize: "var(--ac-text-xs)",
                  fontWeight: 600,
                  color: quote.waived ? "var(--ac-ok)" : "var(--ac-warn)",
                }}
              >
                {quote.waived ? "No charge" : `Fee ${quote.fee} ${quote.currency}`}
                {quote.consumesSession ? " · uses a session" : ""}
              </span>
              <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                {quote.explanation}
              </span>
            </>
          ) : null}

          <input
            type="text"
            name="reason"
            required
            minLength={8}
            placeholder="Reason for the audit row"
            aria-label="Reason"
            style={{ ...FIELD, height: "26px", minWidth: "12rem" }}
          />
          <button type="submit" style={CONTROL} disabled={pending}>
            {(quote?.reason ?? cancelledBy) === "no-show" ? "Confirm no-show" : "Confirm cancellation"}
          </button>
        </form>
      ) : null}

      <Result result={result} />
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Attendance                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Mark or correct one class's attendance.
 *
 * Two selects, a note and a mandatory reason. The reason is what makes this a
 * correction rather than an overwrite: "the tutor said present and ops changed
 * it to absent" is the fact a billing dispute turns on, and it is only a fact
 * if somebody wrote down why.
 *
 * Nothing here decides a consequence. `resolveAttendance` on the server
 * decides all three — the package, the earnings and the notification — and
 * applies them in one transaction. A client that computed "this will use a
 * session" would be a second opinion waiting to disagree.
 */
export function AttendanceMarker({
  sessionId,
  tutorStatus,
  studentStatus,
  enabled,
  corrected,
}: {
  sessionId: string;
  tutorStatus: string | null;
  studentStatus: string | null;
  enabled: boolean;
  corrected: boolean;
}) {
  const [result, setResult] = useState<SessionActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  if (!enabled) {
    return (
      <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        {tutorStatus && studentStatus
          ? `Tutor ${tutorStatus} · student ${studentStatus}`
          : "Not marked"}
      </span>
    );
  }

  // Each control grows from its minimum, so every line it wraps onto is filled
  // edge to edge: one line in the class page's panel, two in the queue's table
  // cell, three on a phone card. `flex-end` puts the bottoms in one line, since
  // the selects carry a label above them and the text inputs do not.
  return (
    <form
      action={(form) => startTransition(async () => setResult(await markAttendanceAction(form)))}
      style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: "6px" }}
    >
      <input type="hidden" name="sessionId" value={sessionId} />

      <label style={{ ...LABEL, flex: "1 1 7rem" }}>
        Tutor
        <select name="tutorStatus" defaultValue={tutorStatus ?? "present"} style={{ ...FIELD, height: "26px", minWidth: "7rem" }}>
          {ATTENDANCE_STATUSES.map((status) => (
            <option key={status} value={status}>
              {ATTENDANCE_LABELS[status]}
            </option>
          ))}
        </select>
      </label>

      <label style={{ ...LABEL, flex: "1 1 7rem" }}>
        Student
        <select name="studentStatus" defaultValue={studentStatus ?? "present"} style={{ ...FIELD, height: "26px", minWidth: "7rem" }}>
          {ATTENDANCE_STATUSES.map((status) => (
            <option key={status} value={status}>
              {ATTENDANCE_LABELS[status]}
            </option>
          ))}
        </select>
      </label>

      <input
        type="text"
        name="note"
        placeholder="Note (optional)"
        aria-label="Note"
        style={{ ...FIELD, height: "26px", minWidth: "9rem", flex: "1 1 9rem" }}
      />
      <input
        type="text"
        name="reason"
        required
        minLength={8}
        placeholder={corrected ? "Why you are correcting it" : "Reason for the audit row"}
        aria-label="Reason"
        style={{ ...FIELD, height: "26px", minWidth: "12rem", flex: "1 1 12rem" }}
      />

      <button type="submit" style={CONTROL} disabled={pending}>
        {corrected ? "Correct" : "Mark"}
      </button>
      <Result result={result} />
    </form>
  );
}
