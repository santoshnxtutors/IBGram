import Link from "next/link";

import { prisma } from "@/lib/db";
import {
  HOLIDAY_SCOPE_LABELS,
  describeHoliday,
  holidaysBlockingSession,
  holidaysBlockingSlot,
  isHolidayScope,
  type Holiday,
} from "@/lib/sessions/holidays";
import { DEFAULT_TIMEZONE, inZone } from "@/lib/sessions/timezone";

import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { isMissingTableError, requireCapability } from "../_lib/access";
import {
  WEEKDAY_LABELS,
  listStudentPicks,
  listTutorPicks,
  loadTimetable,
  type SlotRow,
} from "../_lib/sessions";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { MetricRail, Panel, Section } from "../_ui/page-shell";
import { StatusDot } from "../_ui/marks";
import {
  HolidayForm,
  HolidayLiftButton,
  SlotForm,
  SlotRetireButton,
  TimetablePicker,
} from "./TimetableControls";

export const dynamic = "force-dynamic";
export const metadata = { title: "Timetable | IB Gram Admin" };

/**
 * One tutor's week, built on `TutorAvailability`.
 *
 * ## Why the zone is on every row
 *
 * A slot's weekday is only meaningful in a zone. A tutor in Delhi declaring
 * "Wednesday 16:00-18:00" means Wednesday **in Delhi** — and a 23:00 IST class
 * on a Wednesday is already Thursday 17:30 UTC. Comparing UTC weekdays against
 * an IST slot reports every late-evening Gulf class as outside the tutor's
 * availability, so `slotCovers` does the comparison in the slot's own zone and
 * the grid is laid out from the same reading.
 *
 * Two kinds of problem are surfaced rather than left to be noticed:
 *
 *   - **Uncovered** — a scheduled class no active slot covers. The tutor never
 *     said they were free then, so somebody booked over their life.
 *   - **Conflicts** — two classes whose ranges overlap, found by
 *     `findConflicts`. Back-to-back is not a conflict: a 16:00-17:00 followed
 *     by a 17:00-18:00 is a normal teaching day.
 */

const BASE_PATH = "/admin/timetable";

type SlotView = SlotRow & { covers: string[]; blockedBy: Holiday[] };

/**
 * The holidays that could touch this tutor's week.
 *
 * A local function rather than another export from `_lib/sessions.ts`: this is
 * the only page that asks, and `page-exports.test.ts` means it cannot be
 * exported from here anyway.
 *
 * ## Why the date window is padded by a day at each end
 *
 * The rows store `YYYY-MM-DD` plus a zone, and the week is a pair of instants.
 * A holiday dated the 25th in Pacific/Kiritimati (+14) and one dated the 26th
 * in Pacific/Midway (-11) can both cover the same hour, so a SQL range over
 * the bare week would miss a holiday at either edge. One day of slack covers
 * the whole 26-hour spread of real offsets, and `blockingHolidays` then does
 * the exact comparison in the holiday's own zone. Widen in SQL, narrow in the
 * pure module — the alternative is re-deriving zone maths in a query.
 *
 * ISO dates sort lexicographically, which is why a TEXT column takes a range
 * query at all.
 */
async function loadHolidays(
  tutorId: string,
  studentIds: readonly string[],
  weekStart: Date,
  weekEnd: Date,
): Promise<{ holidays: Holiday[]; error: string | null }> {
  const asDate = (at: Date): string => at.toISOString().slice(0, 10);
  const from = asDate(new Date(weekStart.getTime() - 86_400_000));
  const to = asDate(new Date(weekEnd.getTime() + 86_400_000));

  try {
    const rows = await prisma.teachingHoliday.findMany({
      where: {
        isActive: true,
        endDate: { gte: from },
        startDate: { lte: to },
        // Scoped in the query as well as in `holidayApplies`, so a platform
        // with a thousand tutors on leave does not read all of them to render
        // one week.
        OR: [
          { scope: "platform" },
          { scope: "tutor", tutorId },
          { scope: "student", studentId: { in: [...studentIds] } },
        ],
      },
      orderBy: [{ startDate: "asc" }, { name: "asc" }],
      take: 200,
      select: {
        id: true,
        scope: true,
        tutorId: true,
        studentId: true,
        name: true,
        startDate: true,
        endDate: true,
        timezone: true,
        startTime: true,
        endTime: true,
        isActive: true,
      },
    });

    return {
      // `scope` is a TEXT column with a CHECK, not an enum, so it is narrowed
      // here rather than asserted. A row that somehow holds something else is
      // dropped: `holidayApplies` would return false for it anyway, and a
      // holiday that silently applies to nobody is better read as absent.
      //
      // `flatMap` rather than a `row is Holiday` predicate, which TypeScript
      // refuses: `Holiday`'s id columns are optional and the row's are not, so
      // the predicate type is not assignable to the parameter type. Re-spreading
      // with the narrowed `scope` is the honest version of the same narrowing.
      holidays: rows.flatMap((row) => (isHolidayScope(row.scope) ? [{ ...row, scope: row.scope }] : [])),
      error: null,
    };
  } catch (error) {
    // Rule 12: P2021 by CODE, never by message. Until
    // database/migrations/phase8/004-holidays.sql is applied this is the
    // expected state, and the slots, conflicts and uncovered classes above
    // must keep working.
    if (isMissingTableError(error)) {
      return {
        holidays: [],
        error:
          "Holidays are not available on this environment yet — " +
          "database/migrations/phase8/004-holidays.sql has not been run. " +
          "Everything else on this page is unaffected.",
      };
    }
    return { holidays: [], error: "Could not load holidays for this week." };
  }
}

function activeLabel(slot: SlotView): string {
  if (!slot.isActive) return "Retired";
  const from = slot.effectiveFrom ? slot.effectiveFrom.toISOString().slice(0, 10) : null;
  const to = slot.effectiveTo ? slot.effectiveTo.toISOString().slice(0, 10) : null;
  if (from && to) return `${from} → ${to}`;
  if (from) return `from ${from}`;
  if (to) return `until ${to}`;
  return "Always";
}

function slotColumns(): Array<LedgerColumn<SlotView>> {
  return [
    {
      key: "day",
      header: "Day",
      width: "9rem",
      primary: true,
      cell: (slot) => WEEKDAY_LABELS[slot.dayOfWeek] ?? `Day ${slot.dayOfWeek}`,
    },
    {
      key: "time",
      header: "Hours",
      width: "9rem",
      cell: (slot) => (
        <span className="ac-num">
          {slot.startTime}–{slot.endTime}
        </span>
      ),
    },
    {
      key: "timezone",
      header: "In this zone",
      width: "11rem",
      cell: (slot) => slot.timezone,
    },
    { key: "mode", header: "Mode", width: "7rem", hideOnMobile: true, cell: (slot) => slot.mode },
    {
      key: "window",
      header: "Applies",
      width: "11rem",
      hideOnMobile: true,
      cell: (slot) => activeLabel(slot),
    },
    {
      /**
       * A slot inside a holiday reads as unavailable, not as active.
       *
       * The holiday wins over "Active" because that is what an operator is
       * looking at the row to find out. A slot the tutor declared and a slot
       * they can actually be booked in are different facts, and showing only
       * the first is how somebody books a class on a day the office is shut.
       *
       * Retired still wins over both: a slot that does not apply at all is not
       * made more unavailable by a holiday on top of it.
       */
      key: "state",
      header: "State",
      width: "8rem",
      cell: (slot) => {
        if (!slot.isActive) return <StatusDot tone="idle" label="Retired" />;
        if (slot.blockedBy.length > 0) return <StatusDot tone="warn" label="On holiday" />;
        return <StatusDot tone="ok" label="Active" />;
      },
    },
    {
      key: "holiday",
      header: "Holiday",
      width: "14rem",
      hideOnMobile: true,
      cell: (slot) =>
        slot.blockedBy.length === 0 ? (
          <span style={{ color: "var(--ac-ink-3)" }}>—</span>
        ) : (
          <span style={{ color: "var(--ac-warn)" }}>
            {slot.blockedBy.map((holiday) => describeHoliday(holiday)).join("; ")}
          </span>
        ),
    },
    {
      key: "covers",
      header: "Classes this week",
      width: "8rem",
      align: "right",
      cell: (slot) => <span className="ac-num">{slot.covers.length}</span>,
    },
    {
      key: "act",
      header: "",
      width: "14rem",
      cell: (slot) => <SlotRetireButton slotId={slot.id} enabled={slot.isActive} />,
    },
  ];
}

type HolidayView = Holiday & { who: string; clashes: number };

/**
 * The holidays touching the shown week.
 *
 * Every column declares a width, which is the table rule here and not a style
 * preference: `Ledger` switches to `table-layout: fixed` only when all of them
 * do, and a mixed set left a 7.5rem button column rendering one letter per
 * line.
 */
function holidayColumns(): Array<LedgerColumn<HolidayView>> {
  return [
    {
      key: "scope",
      header: "Whose",
      width: "10rem",
      primary: true,
      cell: (holiday) => HOLIDAY_SCOPE_LABELS[holiday.scope] ?? holiday.scope,
    },
    { key: "who", header: "Who", width: "11rem", cell: (holiday) => holiday.who },
    { key: "name", header: "What", width: "12rem", cell: (holiday) => holiday.name },
    {
      key: "dates",
      header: "Dates",
      width: "12rem",
      cell: (holiday) => (
        <span className="ac-num">
          {holiday.startDate === holiday.endDate
            ? holiday.startDate
            : `${holiday.startDate} → ${holiday.endDate}`}
        </span>
      ),
    },
    {
      key: "hours",
      header: "Hours",
      width: "8rem",
      hideOnMobile: true,
      cell: (holiday) =>
        holiday.startTime && holiday.endTime ? (
          <span className="ac-num">
            {holiday.startTime}–{holiday.endTime}
          </span>
        ) : (
          "All day"
        ),
    },
    {
      /**
       * The zone is a column, not a footnote.
       *
       * "26 January" on its own is the ambiguity this whole feature exists to
       * remove — in Delhi it is a different 24 hours from Dubai, and both are
       * routinely in play for the same class. A reader who cannot see the zone
       * cannot tell which holiday they are looking at.
       */
      key: "zone",
      header: "Read in",
      width: "10rem",
      cell: (holiday) => holiday.timezone,
    },
    {
      key: "clashes",
      header: "Booked inside",
      width: "8rem",
      align: "right",
      cell: (holiday) => (
        <span className="ac-num" style={{ color: holiday.clashes > 0 ? "var(--ac-danger)" : undefined }}>
          {holiday.clashes}
        </span>
      ),
    },
    {
      key: "act",
      header: "",
      width: "14rem",
      cell: (holiday) => <HolidayLiftButton holidayId={holiday.id} />,
    },
  ];
}

export default async function AdminTimetablePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("sessions.manage");
  const query = await searchParams;

  const tutorId = typeof query.tutor === "string" ? query.tutor.trim() : "";
  const weekParam = typeof query.week === "string" ? query.week.trim() : "";
  const weekOf = /^\d{4}-\d{2}-\d{2}$/.test(weekParam)
    ? new Date(`${weekParam}T12:00:00.000Z`)
    : new Date();

  const [tutors, students, view] = await Promise.all([
    listTutorPicks(),
    listStudentPicks(),
    loadTimetable(tutorId, weekOf),
  ]);

  const weekLabel = `${inZone(view.weekStart, view.zone).date} → ${inZone(new Date(view.weekEnd.getTime() - 1), view.zone).date}`;

  /**
   * Holidays, loaded after the week because they are scoped to what is in it.
   *
   * A family's absence is only relevant to the students who actually have a
   * class this week, so the student ids come out of the loaded sessions rather
   * than fetching every holiday on the platform and filtering in memory.
   */
  const studentIds = [
    ...new Set(view.sessions.map((row) => row.studentId).filter((id): id is string => Boolean(id))),
  ];
  const { holidays, error: holidayError } =
    tutorId && !view.error
      ? await loadHolidays(tutorId, studentIds, view.weekStart, view.weekEnd)
      : { holidays: [] as Holiday[], error: null };

  /**
   * The Monday of the shown week, as a local date in the grid's zone.
   *
   * `weekStartIn` builds `weekStart` as `Date.UTC` of the local calendar date,
   * so slicing the ISO string back off it returns that same local date — not a
   * UTC reading of an instant.
   *
   * ponytail: the grid's zone is the first active slot's, so a tutor whose
   * slots are declared in two different zones has the minority ones compared
   * against a Monday that could be a day out. Per-slot week starts if that ever
   * becomes real; today a tutor's slots are all in the tutor's own zone.
   */
  const weekStartDate = view.weekStart.toISOString().slice(0, 10);

  const slots: SlotView[] = view.slots.map((slot) => ({
    ...slot,
    blockedBy: holidaysBlockingSlot(slot, weekStartDate, holidays),
  }));

  /**
   * Classes already booked inside a holiday.
   *
   * Surfaced, never cancelled. Cancelling runs the fee policy in
   * `@/lib/sessions/cancellation` — which decides whether the family is
   * charged, whether a prepaid session is burned and what hits the ledger — and
   * those are money consequences that belong to a human with a written reason,
   * not to a side effect of saving a date. So each one gets a link and an
   * operator decides.
   *
   * A standing panel rather than only the message shown when the holiday was
   * declared, because a class can equally be booked INTO an existing holiday
   * afterwards, by somebody who did not look.
   */
  const bookedInHoliday = view.sessions
    .map((row) => ({ row, blocking: holidaysBlockingSession(row, holidays) }))
    .filter((entry) => entry.blocking.length > 0);

  const nameOf = new Map([...tutors, ...students].map((person) => [person.id, person.name]));

  const holidayViews: HolidayView[] = holidays.map((holiday) => ({
    ...holiday,
    who:
      holiday.scope === "platform"
        ? "Everybody"
        : (nameOf.get(holiday.tutorId ?? holiday.studentId ?? "") ?? "—"),
    // Counted within the shown week only, which is what this page is about.
    clashes: bookedInHoliday.filter((entry) =>
      entry.blocking.some((blocker) => blocker.id === holiday.id),
    ).length,
  }));

  const zones = [
    ...new Set([
      view.zone,
      ...view.slots.map((slot) => slot.timezone),
      ...view.sessions.map((row) => row.studentZone),
      DEFAULT_TIMEZONE,
    ]),
  ];

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Teaching"
        title="Timetable"
        description={
          "A tutor's declared weekly hours, and the classes booked against them. Every slot is read in the " +
          "zone it was declared in — a Delhi tutor's Wednesday is not Wednesday in UTC — and a holiday is a " +
          "date in a zone, so “26 January” in Delhi is not the same 24 hours as in Dubai."
        }
      />

      <div style={{ marginBottom: "16px" }}>
        <TimetablePicker basePath={BASE_PATH} tutorId={tutorId} week={weekParam} tutors={tutors} />
      </div>

      {!tutorId ? (
        <AdminEmptyState
          title="Pick a tutor"
          detail="A timetable belongs to one person. Choose a tutor above to see their declared hours and the week booked against them."
        />
      ) : view.error ? (
        // P2021 or a missing tutor lands here as a sentence. The Phase 8
        // migration has not run on this environment, and a loader that threw
        // would take every admin page down with it.
        <AdminEmptyState title="Could not load this timetable" detail={view.error} />
      ) : (
        <>
          <MetricRail
            metrics={[
              { label: "Tutor", value: view.tutorName },
              { label: "Slot zone", value: view.zone },
              { label: "Week", value: weekLabel },
              { label: "Active slots", value: view.slots.filter((slot) => slot.isActive).length },
              { label: "Classes this week", value: view.sessions.length },
              { label: "Uncovered", value: view.uncovered.length },
              { label: "Conflicts", value: view.conflicts.length },
              { label: "Holidays", value: holidays.length },
              { label: "Booked in a holiday", value: bookedInHoliday.length },
            ]}
          />

          <SlotForm tutorId={tutorId} defaultZone={view.zone} />

          <Ledger
            caption={`${view.tutorName}'s weekly slots`}
            columns={slotColumns()}
            rows={slots}
            getRowKey={(slot) => slot.id}
            getRowState={(slot) =>
              !slot.isActive ? "done" : slot.blockedBy.length > 0 ? "attention" : "idle"
            }
            total={slots.length}
            empty={{
              title: "No slots declared",
              detail:
                "This tutor has not said when they are free. Add a slot above — until then every class shows as uncovered.",
            }}
          />

          <Section label="Holidays">
            {holidayError ? (
              // The migration has not run. A sentence, not a 500: the slots,
              // conflicts and uncovered classes above are all still correct.
              <AdminEmptyState title="Holidays unavailable" detail={holidayError} />
            ) : (
              <>
                <HolidayForm
                  tutorId={tutorId}
                  defaultZone={view.zone}
                  tutors={tutors}
                  students={students}
                  zones={zones}
                />

                <Ledger
                  caption="Holidays touching this week"
                  columns={holidayColumns()}
                  rows={holidayViews}
                  getRowKey={(holiday) => holiday.id}
                  getRowState={(holiday) => (holiday.clashes > 0 ? "danger" : "idle")}
                  total={holidayViews.length}
                  empty={{
                    title: "No holidays in this week",
                    detail:
                      "Nobody is away and the office is open. Declare one above — a closure, a tutor's leave, or a family's absence.",
                  }}
                />
              </>
            )}
          </Section>

          {bookedInHoliday.length > 0 ? (
            /**
             * The label is quoted verbatim in `saveHolidayAction`'s success
             * message, which tells the operator the clashes are "listed under
             * 'Booked inside a holiday' below". Renaming the section breaks
             * that sentence.
             */
            <Section label="Booked inside a holiday">
              <Panel>
                <p
                  style={{
                    margin: "0 0 8px",
                    fontSize: "var(--ac-text-xs)",
                    color: "var(--ac-ink-2)",
                  }}
                >
                  Nothing here has been cancelled. Cancelling charges a fee and can burn a prepaid
                  session, so each of these needs a decision — cancel it, or move it.
                </p>
                <ul style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {bookedInHoliday.map(({ row, blocking }) => (
                    <li
                      key={row.id}
                      style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-danger)" }}
                    >
                      <Link
                        href={`/admin/sessions/${row.id}`}
                        style={{ color: "var(--ac-navy-500)" }}
                      >
                        {row.subject} — {row.tutorLocal.label} {row.tutorZone}
                      </Link>{" "}
                      ({row.studentName}, {row.status}) falls inside{" "}
                      {blocking.map((holiday) => describeHoliday(holiday)).join("; ")}.
                    </li>
                  ))}
                </ul>
              </Panel>
            </Section>
          ) : null}

          {view.conflicts.length > 0 ? (
            <Section label="Double bookings">
              <Panel>
                {/* Both directions of each clash appear, which is right for a
                    report: whoever is fixing it found one of the two rows, and
                    either one must lead to the other. */}
                <ul style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {view.conflicts.map(({ sessionId, conflict }) => (
                    <li
                      key={`${sessionId}-${conflict.with.id}-${conflict.who}`}
                      style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-danger)" }}
                    >
                      <Link href={`/admin/sessions/${sessionId}`} style={{ color: "var(--ac-navy-500)" }}>
                        {inZone(
                          view.sessions.find((row) => row.id === sessionId)?.scheduledAt ??
                            conflict.with.scheduledAt,
                          view.zone,
                        ).label}
                      </Link>{" "}
                      — {conflict.reason} Clashes with{" "}
                      <Link href={`/admin/sessions/${conflict.with.id}`} style={{ color: "var(--ac-navy-500)" }}>
                        {inZone(conflict.with.scheduledAt, view.zone).label}
                      </Link>
                      .
                    </li>
                  ))}
                </ul>
              </Panel>
            </Section>
          ) : null}

          {view.uncovered.length > 0 ? (
            <Section label="Booked outside the declared hours">
              <Panel>
                <ul style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {view.uncovered.map((row) => (
                    <li key={row.id} style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-warn)" }}>
                      <Link href={`/admin/sessions/${row.id}`} style={{ color: "var(--ac-navy-500)" }}>
                        {row.subject}
                      </Link>{" "}
                      — {row.tutorLocal.label} {row.tutorZone}. No active slot covers it
                      {row.studentId ? `, and the family sees ${row.studentLocal.label} ${row.studentZone}.` : "."}
                    </li>
                  ))}
                </ul>
              </Panel>
            </Section>
          ) : null}

          <Section label={`This week, in ${view.zone}`}>
            <Panel>
              {view.sessions.length === 0 ? (
                <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                  Nothing booked in this week.
                </p>
              ) : (
                <ul style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                  {view.sessions.map((row) => (
                    <li key={row.id} style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                      <span className="ac-num">{row.tutorLocal.label}</span> · {row.subject} ·{" "}
                      {row.studentName} · {row.status}
                      {row.studentId ? (
                        <span style={{ color: "var(--ac-ink-3)" }}>
                          {" "}
                          (family sees {row.studentLocal.label} {row.studentZone})
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </Section>
        </>
      )}
    </AdminShell>
  );
}
