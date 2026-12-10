import Link from "next/link";

import { AdminShell } from "../_components/AdminShell";
import { cancelledByLabel } from "@/lib/admin/attribution";
import { AdminPageHeader } from "../_components/AdminPrimitives";
import { can, requireCapability } from "../_lib/access";
import { studioPresenceForSessions } from "../_lib/studio";
import {
  SESSION_STATUSES,
  SESSION_STATUS_LABELS,
  hasActiveSessionFilter,
  listSessions,
  listStudentPicks,
  listTutorPicks,
  parseSessionFilters,
  type SessionRow,
} from "../_lib/sessions";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { activeViewIdFrom } from "../_lib/saved-views";
import { getSurface } from "../_lib/surfaces";
import { FilterChips } from "../_ui/FilterChips";
import { FilterButton } from "../_ui/FilterSheet";
import { SurfaceViewTabs } from "../_ui/SurfaceViewTabs";
import { MetricRail } from "../_ui/page-shell";
import { StatusDot, type DotTone } from "../_ui/marks";
import { PackageScheduler, SessionCreateForm, SessionFilterBar, SessionRowActions } from "./SessionControls";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sessions | IB Gram Admin" };

/**
 * The teaching calendar and ledger.
 *
 * Every row shows its time TWICE — once on the tutor's clock, once on the
 * student's. That is not a nicety. This business teaches students in Dubai,
 * Abu Dhabi and Riyadh from tutors in India, so "the class is at 4pm" is not a
 * fact: it is two different instants depending on who said it. One column plus
 * an operator converting in their head is how a family is told the wrong hour.
 * Both renderings come from `inZone`, so no offset is written down anywhere.
 *
 * Filters are GET params, like `/admin/leads` and `/admin/conversations`: a
 * filtered week is a URL you can paste into a handover note.
 *
 * Deliberately NOT registered as a `surface-query` surface. That engine filters
 * one delegate by its own columns, and the two things this page is for — a
 * per-person local rendering and a date range read as a UTC day — are not
 * columns.
 */

const BASE_PATH = "/admin/sessions";

const STATUS_TONE: Record<string, DotTone> = {
  scheduled: "info",
  completed: "ok",
  cancelled: "idle",
  no_show: "danger",
  rescheduled: "warn",
};

function rowState(row: SessionRow) {
  if (row.status === "no_show") return "danger" as const;
  if (row.status === "cancelled" || row.status === "rescheduled") return "done" as const;
  if (row.status === "completed") return "done" as const;
  return row.marks.length === 0 ? "attention" as const : "idle" as const;
}

/**
 * One instant, two clocks, stacked.
 *
 * The zone name is printed beside each reading rather than left implied.
 * Neither `User` nor `Tutor` carries a `timezone` column, so a zone is derived
 * from the tutor's declared availability and the student's city — and when
 * that derivation falls back to the default, an operator can see "Asia/Kolkata"
 * sitting under a Dubai family's name and go and fix the profile, instead of
 * reading a wrong time that looks perfectly right.
 */
function Clock({ label, time, zone }: { label: string; time: string; zone: string }) {
  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: "1px" }}>
      <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>{label}</span>
      <span className="ac-num" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink)", fontWeight: 600 }}>
        {time}
      </span>
      <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>{zone}</span>
    </span>
  );
}

/**
 * Every column declares a width.
 *
 * The Ledger only switches to `table-layout: fixed` when the whole table is
 * budgeted; a partly budgeted one crushes columns to nothing, which shipped
 * once as a button rendering one letter per line.
 */
// The page already gates on `sessions.manage`, so everybody who can read
// this table can act on it — hence no per-row permission parameter.
// The fee is finance (`money.rates`): without it there is no Fee column at
// all, and the read leaves the figure null.
function columns(seesFees: boolean): Array<LedgerColumn<SessionRow>> {
  return [
    {
      key: "subject",
      header: "Class",
      width: "15rem",
      primary: true,
      sortable: true,
      cell: (row) => (
        <span style={{ display: "inline-flex", flexDirection: "column", gap: "2px" }}>
          <span style={{ fontWeight: 600 }}>{row.subject}</span>
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            {row.tutorName} → {row.studentName}
          </span>
        </span>
      ),
    },
    {
      // Keyed on the COLUMN it orders by, because the header link sends
      // `?sort=<key>`. Both time columns render the same instant, so only this
      // one is sortable — ordering by the student's clock would be the same
      // query under a second name.
      key: "scheduledAt",
      header: "Tutor's local time",
      width: "12rem",
      sortable: true,
      cell: (row) => <Clock label={row.tutorName} time={row.tutorLocal.label} zone={row.tutorZone} />,
    },
    {
      key: "studentTime",
      header: "Student's local time",
      width: "12rem",
      cell: (row) =>
        row.studentId ? (
          <Clock label={row.studentName} time={row.studentLocal.label} zone={row.studentZone} />
        ) : (
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>No student</span>
        ),
    },
    {
      key: "durationMinutes",
      header: "Minutes",
      width: "5rem",
      align: "right",
      sortable: true,
      hideOnMobile: true,
      cell: (row) => <span className="ac-num">{row.durationMinutes}</span>,
    },
    {
      key: "status",
      header: "Status",
      width: "8rem",
      sortable: true,
      cell: (row) => (
        <span style={{ display: "inline-flex", flexDirection: "column", gap: "2px" }}>
          <StatusDot
            tone={STATUS_TONE[row.status] ?? "idle"}
            label={SESSION_STATUS_LABELS[row.status as keyof typeof SESSION_STATUS_LABELS] ?? row.status}
          />
          {cancelledByLabel(row.cancelledBy) ? (
            <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>{cancelledByLabel(row.cancelledBy)}</span>
          ) : null}
          {row.lateStartMinutes ? (
            <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>Started {row.lateStartMinutes} min late</span>
          ) : null}
        </span>
      ),
    },
    {
      key: "attendance",
      header: "Attendance",
      width: "9rem",
      hideOnMobile: true,
      cell: (row) =>
        row.marks.length === 0 ? (
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>Not marked</span>
        ) : (
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
            {row.marks.map((mark) => `${mark.role} ${mark.status}`).join(" · ")}
          </span>
        ),
    },
    ...(seesFees
      ? [
          {
            key: "fee",
            header: "Fee charged",
            width: "8rem",
            align: "right" as const,
            hideOnMobile: true,
            cell: (row: SessionRow) =>
              row.cancellationFee === null ? (
                <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>—</span>
              ) : (
                <span className="ac-num">
                  {row.cancellationFee} {row.currency}
                </span>
              ),
          },
        ]
      : []),
    {
      key: "act",
      header: "",
      width: "26rem",
      cell: (row) => (
        <SessionRowActions
          sessionId={row.id}
          status={row.status}
          tutorZone={row.tutorZone}
          mayManage
          seesFees={seesFees}
          href={`${BASE_PATH}/${row.id}`}
        />
      ),
    },
  ];
}

export default async function AdminSessionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const viewer = await requireCapability("sessions.manage");
  const seesFees = viewer.capabilities.has("money.rates");
  const query = await searchParams;
  const filters = parseSessionFilters(query);

  const [list, tutors, students, mayWatch] = await Promise.all([
    listSessions(filters, query),
    listTutorPicks(),
    listStudentPicks(),
    can("classroom.watch"),
  ]);

  // What each "running" class's Studio room actually holds — the list itself
  // is inferred from status and the clock, not from who is there.
  const rooms = await studioPresenceForSessions(mayWatch ? list.liveNow.map((row) => row.id) : []);

  const byStatus = (status: string) => list.byStatus[status] ?? 0;
  const allCount = Object.values(list.byStatus).reduce((sum, count) => sum + count, 0);
  const defaultZone = list.rows[0]?.tutorZone ?? "Asia/Kolkata";

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Teaching"
        title="Sessions"
        description={
          "Every class, in both people's local time. Rescheduling creates a new row linked to the old one, " +
          "and a cancellation shows its fee before it charges it."
        }
      />

      <MetricRail
        metrics={[
          { label: "All classes", value: allCount, href: BASE_PATH },
          ...SESSION_STATUSES.map((status) => ({
            label: SESSION_STATUS_LABELS[status],
            value: byStatus(status),
            href: `${BASE_PATH}?status=${status}`,
            active: filters.status === status,
          })),
          { label: "Matching filter", value: list.total },
        ]}
      />

      {/* The live wall, gated on classroom.watch: "which classes are running
          right now" is a different permission from managing the calendar,
          because it shows who is in each room and joinable meeting links. */}
      {mayWatch && list.liveNow.length > 0 ? (
        <div
          style={{
            marginBottom: "16px",
            padding: "12px",
            borderRadius: "var(--ac-radius)",
            border: "1px solid var(--ac-green-600)",
            background: "var(--ac-ok-50)",
          }}
        >
          {/* The wall is capped (LIVE_WALL_LIMIT) and says so when it bites.
              "Running now (50)" with 70 on air is the ledger's old 200-row lie
              in miniature — and the probe behind the flag only knows THAT there
              are more, never how many, so the heading does not pretend to. */}
          <p style={{ fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-ok)" }}>
            {list.liveTruncated
              ? `Running now (first ${list.liveNow.length}, and more)`
              : `Running now (${list.liveNow.length})`}
          </p>
          <p style={{ marginTop: "2px", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
            Scheduled to be running. Who is really in each room, for how long, and Watch invisibly are on the{" "}
            <Link href="/admin/studio/" style={{ color: "var(--ac-navy-500)", fontWeight: 600 }}>
              Studio wall
            </Link>
            .
          </p>
          <ul style={{ marginTop: "6px", display: "flex", flexDirection: "column", gap: "4px" }}>
            {list.liveNow.map((row) => {
              const room = rooms.get(row.id);
              return (
              <li key={row.id} style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                {row.subject} · {row.tutorName} → {row.studentName} · started {row.tutorLocal.time}{" "}
                {row.tutorZone}
                {/* A Studio class shows its room, never a meeting link: joining
                    one visibly is what the wall's Watch invisibly is for. */}
                {room ? (
                  <span style={{ color: room.present.length ? "var(--ac-ink-2)" : "var(--ac-danger)" }}>
                    {" · "}
                    {room.present.length ? `In the room: ${room.present.join(", ")}` : "Nobody in the Studio room"}
                  </span>
                ) : row.meetLink ? (
                  <a
                    href={row.meetLink}
                    rel="noreferrer noopener"
                    target="_blank"
                    style={{ marginLeft: "6px", color: "var(--ac-navy-500)" }}
                  >
                    Join
                  </a>
                ) : null}
              </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <SessionCreateForm tutors={tutors} students={students} defaultZone={defaultZone} />

      <PackageScheduler />

      <Ledger
        caption="Teaching sessions"
        columns={columns(seesFees)}
        rows={list.rows}
        getRowKey={(row) => row.id}
        getRowHref={(row) => `${BASE_PATH}/${row.id}`}
        getRowState={rowState}
        // The 200-row cap and the banner that confessed it are both gone: the
        // table is a window on an ordered list now, `total` is a real count and
        // the pager says which window you are looking at. Nothing is hidden, so
        // there is nothing left to warn about.
        basePath={BASE_PATH}
        query={query}
        multiSort={list.sort}
        total={list.total}
        pageState={list.page}
        // A missing table degrades to a sentence in place of the table rather
        // than a 500 that takes the whole console with it. The Phase 8
        // migration genuinely has not run yet.
        error={list.error}
        toolbar={
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SurfaceViewTabs
                surface="sessions"
                surfacePath={BASE_PATH}
                allLabel="All classes"
                activeViewId={activeViewIdFrom(query)}
                filters={list.viewFilters}
                sort={list.sort}
              />
              <FilterButton
                fields={getSurface("sessions")?.filterFields ?? []}
                clauses={list.clauses}
                basePath={BASE_PATH}
                query={query}
              />
            </div>
            <SessionFilterBar
              basePath={BASE_PATH}
              filters={filters}
              tutors={tutors}
              students={students}
            />
          </div>
        }
        banner={
          <FilterChips
            clauses={list.clauses}
            fields={getSurface("sessions")?.filterFields ?? []}
            basePath={BASE_PATH}
            query={query}
          />
        }
        empty={{
          title: hasActiveSessionFilter(filters) ? "No classes match this filter" : "No classes yet",
          detail: hasActiveSessionFilter(filters)
            ? "Clear a filter above, or widen the date range."
            : "Book one above, or let a paid package generate a conflict-free set.",
        }}
      />
    </AdminShell>
  );
}
