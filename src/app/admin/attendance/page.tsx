import Link from "next/link";

import { attendanceBand, isAttendanceStatus } from "@/lib/sessions/attendance";

import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader } from "../_components/AdminPrimitives";
import { can, requireCapability } from "../_lib/access";
import {
  hasActiveSessionFilter,
  listAttendanceQueue,
  listStudentPicks,
  listTutorPicks,
  parseSessionFilters,
  type SessionRow,
} from "../_lib/sessions";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { MetricRail } from "../_ui/page-shell";
import { StatusDot, type DotTone } from "../_ui/marks";
import { AttendanceMarker, SessionFilterBar } from "../sessions/SessionControls";

export const dynamic = "force-dynamic";
export const metadata = { title: "Attendance | IB Gram Admin" };

/**
 * The marking screen.
 *
 * A tutor marks their own class; operations correct it afterwards with a
 * written reason. The correction is the point: "the tutor said present and ops
 * changed it to absent" is a different fact from either one alone, and it is
 * the fact a billing dispute turns on — so every mark here demands a sentence
 * and `mutateAs` writes it onto the audit row inside the same transaction as
 * the change.
 *
 * One mark applies **three consequences at once**, all inside that one
 * transaction: the package's remaining sessions, the tutor's earnings, and the
 * parent's notification. `resolveAttendance` decides all three, so they cannot
 * disagree, and the plan's "Done when" is precisely that they move together.
 *
 * A queue, not a list: only classes that have already happened. Including next
 * month's would make this a calendar, and the calendar is `/admin/sessions`.
 */

const BASE_PATH = "/admin/attendance";

const MARK_TONE: Record<string, DotTone> = {
  present: "ok",
  late: "warn",
  absent: "danger",
  excused: "info",
};

function markOf(row: SessionRow, role: "tutor" | "student") {
  return row.marks.find((mark) => mark.role === role) ?? null;
}

function Mark({ row, role }: { row: SessionRow; role: "tutor" | "student" }) {
  const mark = markOf(row, role);
  if (!mark || !isAttendanceStatus(mark.status)) {
    return <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>Not marked</span>;
  }
  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: "1px" }}>
      <StatusDot tone={MARK_TONE[mark.status] ?? "idle"} label={mark.status} />
      <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        {mark.markedById ? "corrected by ops" : "tutor-marked"}
      </span>
    </span>
  );
}

// The page gates on `attendance.manage`, so a reader here is a marker; the
// only per-row condition left is whether there is a student to mark.
function columns(): Array<LedgerColumn<SessionRow>> {
  return [
    {
      key: "subject",
      header: "Class",
      width: "14rem",
      primary: true,
      cell: (row) => (
        <span style={{ display: "inline-flex", flexDirection: "column", gap: "2px" }}>
          <Link href={`/admin/sessions/${row.id}`} style={{ fontWeight: 600, color: "var(--ac-navy-500)" }}>
            {row.subject}
          </Link>
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            {row.tutorName} → {row.studentName}
          </span>
        </span>
      ),
    },
    {
      key: "tutorTime",
      header: "Tutor's clock",
      width: "11rem",
      cell: (row) => (
        <span style={{ display: "inline-flex", flexDirection: "column", gap: "1px" }}>
          <span className="ac-num" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink)" }}>
            {row.tutorLocal.label}
          </span>
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>{row.tutorZone}</span>
        </span>
      ),
    },
    {
      key: "studentTime",
      header: "Student's clock",
      width: "11rem",
      hideOnMobile: true,
      cell: (row) =>
        row.studentId ? (
          <span style={{ display: "inline-flex", flexDirection: "column", gap: "1px" }}>
            <span className="ac-num" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink)" }}>
              {row.studentLocal.label}
            </span>
            <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
              {row.studentZone}
            </span>
          </span>
        ) : (
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>No student</span>
        ),
    },
    {
      key: "tutorMark",
      header: "Tutor",
      width: "8rem",
      cell: (row) => <Mark row={row} role="tutor" />,
    },
    {
      key: "studentMark",
      header: "Student",
      width: "8rem",
      cell: (row) => <Mark row={row} role="student" />,
    },
    {
      key: "act",
      header: "Mark or correct",
      width: "34rem",
      // Five controls: on a phone they need the whole card, not what is left
      // beside the label.
      stackOnMobile: true,
      cell: (row) => (
        <AttendanceMarker
          sessionId={row.id}
          tutorStatus={markOf(row, "tutor")?.status ?? null}
          studentStatus={markOf(row, "student")?.status ?? null}
          enabled={Boolean(row.studentId)}
          corrected={row.marks.length > 0}
        />
      ),
    },
  ];
}

export default async function AdminAttendancePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("attendance.manage");
  const query = await searchParams;
  const filters = parseSessionFilters(query);

  const [queue, tutors, students, mayManageSessions] = await Promise.all([
    listAttendanceQueue(filters),
    listTutorPicks(),
    listStudentPicks(),
    can("sessions.manage"),
  ]);

  /**
   * The band for the filtered set, not for the business.
   *
   * `attendanceBand` returns null below five classes on purpose: a student with
   * one absence out of one class is not a 0% attender, they are somebody nobody
   * has enough information about. Rendering "—" rather than a number is the
   * honest reading of that.
   */
  const marked = queue.rows.filter((row) => markOf(row, "student") !== null);
  const attended = marked.filter((row) => {
    const mark = markOf(row, "student");
    return mark ? mark.status === "present" || mark.status === "late" : false;
  }).length;
  const band = attendanceBand({ attended, total: marked.length });

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Teaching"
        title="Attendance"
        description={
          "Classes that have already happened. A mark updates the package's remaining sessions, the tutor's " +
          "earnings and the family's notification in one transaction — or none of them."
        }
      />

      <MetricRail
        metrics={[
          { label: "In the queue", value: queue.rows.length, href: BASE_PATH },
          { label: "Not marked yet", value: queue.unmarked },
          { label: "Marked", value: marked.length },
          {
            label: band ? `Attendance (${band.band})` : "Attendance",
            value: band ? `${band.rate}%` : "—",
          },
        ]}
      />

      <Ledger
        caption="Attendance queue"
        columns={columns()}
        rows={queue.rows}
        getRowKey={(row) => row.id}
        getRowState={(row) => (row.marks.length === 0 ? "attention" : "done")}
        total={queue.rows.length}
        // P2021 lands here as a sentence, because the Phase 8 migration has not
        // run on this environment and a loader that threw would take the whole
        // console down.
        error={queue.error}
        toolbar={
          <SessionFilterBar
            basePath={BASE_PATH}
            filters={filters}
            tutors={tutors}
            students={students}
          />
        }
        banner={
          mayManageSessions ? (
            <p
              style={{
                padding: "8px 12px",
                borderBottom: "1px solid var(--ac-line)",
                background: "var(--ac-surface-2)",
                fontSize: "var(--ac-text-xs)",
                color: "var(--ac-ink-2)",
              }}
            >
              Cancelling or moving a class is on{" "}
              <Link href="/admin/sessions" style={{ color: "var(--ac-navy-500)", textDecoration: "underline" }}>
                Sessions
              </Link>
              . Marking a tutor absent here cancels the class, refunds nothing to charge, and tells the
              family — it does not need a cancellation as well.
            </p>
          ) : null
        }
        empty={{
          title: hasActiveSessionFilter(filters)
            ? "No classes match this filter"
            : "Nothing waiting to be marked",
          detail: hasActiveSessionFilter(filters)
            ? "Clear a filter above, or widen the date range."
            : "A class appears here once its start time has passed.",
        }}
      />
    </AdminShell>
  );
}
