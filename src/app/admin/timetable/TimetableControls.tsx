"use client";

import { useState, useTransition } from "react";
import Link from "next/link";

import { AC_MENU, SearchSelect } from "@/components/ui/search-select";
import { HOLIDAY_SCOPES, HOLIDAY_SCOPE_LABELS } from "@/lib/sessions/holidays";

import { liftHolidayAction, saveHolidayAction } from "../_lib/holiday-actions";
import { retireSlotAction, saveSlotAction } from "../_lib/session-actions";
import {
  WEEKDAY_LABELS,
  type PersonPick,
  type SessionActionResult,
} from "../_lib/sessions-shared";

/**
 * The timetable's controls: pick a tutor and a week, add or retire a slot.
 *
 * Values come from `../_lib/sessions-shared`, which carries no `server-only`.
 * Importing them from `../_lib/sessions` instead would pull `server-only` into
 * the browser bundle and return HTTP 500 on every page under `/admin`, because
 * they share one webpack compilation. That is not hypothetical — it happened in
 * Phase 7 and `server-only-boundary.test.ts` exists because of it.
 *
 * `@/lib/sessions/holidays` is safe here for the same reason: it is pure, and
 * imports only `./conflicts` and `./timezone`, which are too. The scope labels
 * come from there rather than being retyped, so the form, the ledger and the
 * audit message cannot drift about what "platform" means.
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

/** Tutor and week, as GET params — so a week is a URL. */
export function TimetablePicker({
  basePath,
  tutorId,
  week,
  tutors,
}: {
  basePath: string;
  tutorId: string;
  week: string;
  tutors: PersonPick[];
}) {
  return (
    <form
      method="get"
      action={basePath}
      style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: "8px" }}
    >
      <div style={LABEL}>
        Tutor
        <SearchSelect
          name="tutor"
          label="Tutor"
          defaultValue={tutorId}
          options={picks(tutors)}
          placeholder="Pick a tutor"
          searchPlaceholder={`Search ${tutors.length} tutors by name`}
          className="w-full"
          style={FIELD}
          menuClassName={AC_MENU}
        />
      </div>

      <label style={LABEL}>
        Week containing
        <input type="date" name="week" defaultValue={week} style={FIELD} />
      </label>

      <button type="submit" style={{ ...CONTROL, height: "32px" }}>
        Show
      </button>
      {tutorId ? (
        <Link href={basePath} style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-navy-500)" }}>
          Clear
        </Link>
      ) : null}
    </form>
  );
}

/**
 * Declare a weekly slot.
 *
 * The timezone field is mandatory and pre-filled with the tutor's own, because
 * a slot's weekday only means something in a zone: "Wednesday 16:00-18:00" in
 * Delhi is not the same set of instants as Wednesday in UTC, and a late-evening
 * Gulf class sits on the next UTC day. `slotCovers` compares in the slot's
 * zone for exactly that reason.
 */
export function SlotForm({
  tutorId,
  defaultZone,
}: {
  tutorId: string;
  defaultZone: string;
}) {
  const [result, setResult] = useState<SessionActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  if (!tutorId) return null;

  return (
    <form
      action={(form) => startTransition(async () => setResult(await saveSlotAction(form)))}
      style={{
        marginBottom: "16px",
        padding: "12px",
        borderRadius: "var(--ac-radius)",
        border: "1px solid var(--ac-line)",
        background: "var(--ac-surface-2)",
        display: "flex",
        flexWrap: "wrap",
        gap: "10px",
        alignItems: "flex-end",
      }}
    >
      <input type="hidden" name="tutorId" value={tutorId} />
      <input type="hidden" name="slotId" value="" />

      <label style={LABEL}>
        Day
        <select name="dayOfWeek" defaultValue="1" style={FIELD}>
          {WEEKDAY_LABELS.map((day, index) => (
            <option key={day} value={index}>
              {day}
            </option>
          ))}
        </select>
      </label>

      <label style={LABEL}>
        From
        <input type="time" name="startTime" required defaultValue="16:00" style={FIELD} />
      </label>

      <label style={LABEL}>
        To
        <input type="time" name="endTime" required defaultValue="18:00" style={FIELD} />
      </label>

      <label style={LABEL}>
        In this timezone
        <input type="text" name="timezone" required defaultValue={defaultZone} style={FIELD} />
      </label>

      <label style={LABEL}>
        Mode
        <select name="mode" defaultValue="online" style={FIELD}>
          <option value="online">Online</option>
          <option value="in-person">In person</option>
        </select>
      </label>

      <label style={LABEL}>
        Applies from (optional)
        <input type="date" name="effectiveFrom" style={FIELD} />
      </label>

      <label style={LABEL}>
        Until (optional)
        <input type="date" name="effectiveTo" style={FIELD} />
      </label>

      <label style={LABEL}>
        Note (optional)
        <input type="text" name="reason" style={{ ...FIELD, minWidth: "12rem" }} />
      </label>

      <button type="submit" style={{ ...CONTROL, height: "32px" }} disabled={pending}>
        Add slot
      </button>
      <Result result={result} />
    </form>
  );
}

/**
 * Retire a slot rather than delete it.
 *
 * `effectiveTo` is dated and `isActive` goes false. Deleting the row would
 * erase why last term's classes were scheduled the way they were, which is
 * what the two effective-date columns were added for.
 */
export function SlotRetireButton({ slotId, enabled }: { slotId: string; enabled: boolean }) {
  const [result, setResult] = useState<SessionActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  if (!enabled) return null;

  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
      <form
        action={(form) => startTransition(async () => setResult(await retireSlotAction(form)))}
        style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
      >
        <input type="hidden" name="slotId" value={slotId} />
        <input type="date" name="on" aria-label="Stops applying on" style={{ ...FIELD, height: "26px" }} />
        <button type="submit" style={CONTROL} disabled={pending}>
          Retire
        </button>
      </form>
      <Result result={result} />
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Holidays                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Declare a holiday.
 *
 * ## The two controls that are not optional
 *
 * **Scope**, because a holiday is whose. A tutor's leave, a family's absence
 * and a platform closure have three different consequences, and the scope is
 * the only thing keeping them apart — so the id field follows the scope rather
 * than sitting beside it. Showing the tutor picker during a platform closure
 * invites somebody to fill it in, and a `platform` row naming a tutor reads
 * two contradictory ways.
 *
 * **Timezone**, because a holiday is a DATE, not an instant. "26 January" is a
 * different 24 hours in Delhi and in Dubai, and this business teaches Gulf
 * students from Indian tutors, so the field is pre-filled from the slot zone
 * and never hidden. A `<select>` of the zones actually in play rather than free
 * text: the server refuses an unknown zone outright instead of defaulting it,
 * so a typo here would be a rejected form rather than a wrong holiday.
 *
 * The hours are a pair. Both empty blocks the whole of each day; both filled
 * blocks only those hours of each day. One of the two is refused with a
 * sentence, not "Invalid input" — a half-day with no end is a question, not an
 * error.
 */
export function HolidayForm({
  tutorId,
  defaultZone,
  tutors,
  students,
  zones,
}: {
  tutorId: string;
  defaultZone: string;
  tutors: PersonPick[];
  students: PersonPick[];
  zones: string[];
}) {
  const [result, setResult] = useState<SessionActionResult | null>(null);
  const [scope, setScope] = useState<string>("platform");
  const [pending, startTransition] = useTransition();

  return (
    <form
      action={(form) => startTransition(async () => setResult(await saveHolidayAction(form)))}
      style={{
        marginBottom: "16px",
        padding: "12px",
        borderRadius: "var(--ac-radius)",
        border: "1px solid var(--ac-line)",
        background: "var(--ac-surface-2)",
        display: "flex",
        flexWrap: "wrap",
        gap: "10px",
        alignItems: "flex-end",
      }}
    >
      <label style={LABEL}>
        Whose holiday
        <select
          name="scope"
          value={scope}
          onChange={(event) => setScope(event.target.value)}
          style={FIELD}
        >
          {HOLIDAY_SCOPES.map((value) => (
            <option key={value} value={value}>
              {HOLIDAY_SCOPE_LABELS[value]}
            </option>
          ))}
        </select>
      </label>

      {/* Hidden when the scope does not use it, so a stale id cannot ride
          along on the payload. The action clears it server-side as well —
          a disabled control is not a guarantee, it is a convenience. */}
      {scope === "tutor" ? (
        <div style={LABEL}>
          Which tutor
          <SearchSelect
            name="tutorId"
            label="Which tutor"
            defaultValue={tutorId}
            options={picks(tutors)}
            placeholder="Pick a tutor"
            searchPlaceholder={`Search ${tutors.length} tutors by name`}
            className="w-full"
            style={FIELD}
            menuClassName={AC_MENU}
          />
        </div>
      ) : null}

      {scope === "student" ? (
        <div style={LABEL}>
          Which student
          <SearchSelect
            name="studentId"
            label="Which student"
            options={picks(students)}
            placeholder="Pick a student"
            searchPlaceholder={`Search ${students.length} students by name`}
            className="w-full"
            style={FIELD}
            menuClassName={AC_MENU}
          />
        </div>
      ) : null}

      <label style={LABEL}>
        What it is
        <input
          type="text"
          name="name"
          required
          placeholder="Republic Day"
          style={{ ...FIELD, minWidth: "11rem" }}
        />
      </label>

      <label style={LABEL}>
        First day
        <input type="date" name="startDate" required style={FIELD} />
      </label>

      <label style={LABEL}>
        Last day
        <input type="date" name="endDate" required style={FIELD} />
      </label>

      <label style={LABEL}>
        Those dates are in
        <select name="timezone" defaultValue={defaultZone} style={FIELD}>
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zone}
            </option>
          ))}
        </select>
      </label>

      <label style={LABEL}>
        From (half day only)
        <input type="time" name="startTime" style={FIELD} />
      </label>

      <label style={LABEL}>
        To (half day only)
        <input type="time" name="endTime" style={FIELD} />
      </label>

      <label style={LABEL}>
        Why (goes on the audit row)
        <input
          type="text"
          name="reason"
          required
          minLength={8}
          placeholder="School closed for Republic Day"
          style={{ ...FIELD, minWidth: "14rem" }}
        />
      </label>

      <button type="submit" style={{ ...CONTROL, height: "32px" }} disabled={pending}>
        Declare holiday
      </button>
      <Result result={result} />

      <p
        style={{
          flexBasis: "100%",
          margin: 0,
          fontSize: "var(--ac-text-xs)",
          color: "var(--ac-ink-3)",
        }}
      >
        Leave both times empty to block the whole of each day. Classes already booked inside a new
        holiday are <strong>not</strong> cancelled — cancelling charges a fee and can burn a prepaid
        session, so each one is listed below for a decision.
      </p>
    </form>
  );
}

/**
 * Lift a holiday.
 *
 * Deactivated and kept, never deleted — the same rule as retiring a slot. A
 * deleted holiday erases why a week of classes was moved, which is the one
 * question anybody asks about a holiday afterwards.
 */
export function HolidayLiftButton({ holidayId }: { holidayId: string }) {
  const [result, setResult] = useState<SessionActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
      <form
        action={(form) => startTransition(async () => setResult(await liftHolidayAction(form)))}
        style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
      >
        <input type="hidden" name="holidayId" value={holidayId} />
        <input
          type="text"
          name="reason"
          required
          minLength={8}
          aria-label="Why it is being lifted"
          placeholder="Why lift it"
          style={{ ...FIELD, height: "26px", minWidth: "8rem" }}
        />
        <button type="submit" style={CONTROL} disabled={pending}>
          Lift
        </button>
      </form>
      <Result result={result} />
    </span>
  );
}
