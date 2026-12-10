import Link from "next/link";

import { prisma } from "@/lib/db";
import { normaliseImageUrl } from "@/lib/cms/public-tutors";
import { istTime } from "@/lib/demos/calendar";

import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader, adminFilterHref } from "../_components/AdminPrimitives";
import { StatusSelect } from "../_components/StatusSelect";
import { can, canSeeContactDetails, isMissingTableError, requireCapability } from "../_lib/access";
import { maskEmail, maskPhone } from "../_lib/masking";
import { noteWithoutMoney } from "../_lib/money-fields";
import { MetricRail, Section } from "../_ui/page-shell";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { offsetFor, parseMultiSort, parsePage, toPrismaOrderBy } from "../_ui/ledger-state";
import { PersonChip, StatusDot, Timestamp, type DotTone } from "../_ui/marks";
import { RevealField } from "../_ui/RevealField";
import { DemoCalendar, type CalendarBooking } from "./DemoCalendar";
import { DemoRowActions } from "./DemoLifecycleActions";
import { ScheduleDemoForm } from "./ScheduleDemoForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Demo bookings | IB Gram Admin" };

const BASE_PATH = "/admin/demo-bookings";

/** The values `/admin/api/demo-bookings/[id]` accepts, in the order work moves through them. */
const STATUSES = ["new", "contacted", "scheduled", "completed", "cancelled"] as const;

/**
 * SECURITY: these keys go straight into `orderBy: { [key]: dir }`, so the
 * allow-list IS the security boundary. Every entry is a real column on
 * DemoRequest — the student and tutor names are relations and cannot be here,
 * because ordering by them would 500 rather than silently do nothing.
 */
const SORTABLE_KEYS = ["createdAt", "preferredAt", "subject", "status"] as const;

/** Exactly the fields `select` below returns. */
type Row = {
  id: string;
  subject: string;
  preferredAt: Date;
  notes: string | null;
  status: string;
  createdAt: Date;
  student: {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
    avatarUrl: string | null;
    // Nullable: a student can book a demo before filling the profile in, which
    // is why the phone column has a "no profile yet" state rather than a blank.
    studentProfile: { id: string; phone: string; curriculum: string; grade: string } | null;
  };
  tutor: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
    phone: string | null;
    email: string | null;
  };
};

/** The five tones are the whole vocabulary — `cancelled` is over, not broken. */
const STATUS_TONE: Record<string, DotTone> = {
  new: "warn", // needs someone
  contacted: "info", // in flight
  scheduled: "info",
  completed: "ok",
  cancelled: "idle",
};

const STATUS_LABEL: Record<string, string> = {
  new: "New",
  contacted: "Contacted",
  scheduled: "Scheduled",
  completed: "Completed",
  cancelled: "Cancelled",
};

/** `Object.hasOwn`, never a bare lookup: `value` arrives from the query string,
 *  and `STATUS_TONE["__proto__"]` is truthy. */
function statusTone(value: string): DotTone {
  return Object.hasOwn(STATUS_TONE, value) ? STATUS_TONE[value]! : "idle";
}

function statusLabel(value: string): string {
  if (!value) return "Not set";
  return Object.hasOwn(STATUS_LABEL, value) ? STATUS_LABEL[value]! : value;
}

/** One name per row, used by the primary cell AND by getRowLabel. */
function displayName(row: Row): string {
  const name = [row.student.firstName, row.student.lastName].filter(Boolean).join(" ").trim();
  // The email is the last resort for naming a row, and it is the one thing this
  // page masks everywhere else — so mask it here too rather than printing it
  // unmasked in the row's accessible name.
  return name || maskEmail(row.student.email);
}

/**
 * Columns, built for who is looking.
 *
 * An owner or lead reads contact details directly — see `canSeeContactDetails`.
 * Everyone else gets the masked value plus a reveal control, which is where the
 * written reason, the daily cap and /admin/logs/reveals do their work. Built per
 * viewer rather than masked in CSS, so the masked string is all that ever
 * reaches the browser and the real value is not in the page source for anybody
 * who opens dev tools. This page used to print all four details raw, with live
 * mailto: and wa.me links beside them — masked data with a working mailto next
 * to it is worse than none, because the reveal log then says nobody looked.
 *
 * DemoRequest is deliberately absent from the server's REVEALABLE allow-list:
 * it stores studentId/tutorId and carries no contact columns, so each reveal
 * goes through the record the detail actually lives on — the student's email on
 * their User row, their phone on StudentProfile, and both of the tutor's on
 * Tutor. A `subjectType="demo"` would be a button the server always refuses.
 */
function buildColumns(showContact: boolean, mayManage: boolean): Array<LedgerColumn<Row>> {
  const contact = (
    value: string | null,
    masked: string,
    subjectType: "user" | "student" | "tutor",
    subjectId: string,
    field: "phone" | "email",
    label: string,
  ) => {
    if (!value) return "—";
    if (showContact) return value;
    return (
      <RevealField
        masked={masked}
        subjectType={subjectType}
        subjectId={subjectId}
        field={field}
        label={label}
      />
    );
  };

  return [
    {
      key: "student",
      header: "Student",
      width: "15rem",
      primary: true,
      cell: (row: Row) => {
        const profile = row.student.studentProfile;
        const chip = (
          <PersonChip
            name={displayName(row)}
            detail={profile ? `${profile.curriculum} · ${profile.grade}` : "No profile yet"}
            photoUrl={row.student.avatarUrl}
          />
        );
        // The row has no detail route of its own, so the primary cell links to
        // the record an operator actually wants next — and only when the
        // profile exists, since /admin/students/[id] is keyed by profile id.
        return profile ? <Link href={`/admin/students/${profile.id}`}>{chip}</Link> : chip;
      },
    },
    // The width matters beyond this one column: `Ledger` only switches to
    // `table-layout: fixed` when EVERY column is budgeted, so the single
    // missing width here left the other eleven as hints the browser was free to
    // ignore — and under `auto` it ignores them, which is how the 11rem status
    // dropdown ends up a few pixels wide.
    { key: "subject", header: "Subject", width: "10rem", sortable: true, cell: (row: Row) => row.subject || "—" },
    {
      key: "studentEmail",
      header: "Student email",
      width: "14rem",
      cell: (row: Row) =>
        contact(
          row.student.email,
          maskEmail(row.student.email),
          // A student's email is on the User row, so the subject is the user.
          "user",
          row.student.id,
          "email",
          `${displayName(row)}'s email`,
        ),
    },
    {
      key: "studentPhone",
      header: "Student phone",
      width: "11rem",
      hideOnMobile: true,
      cell: (row: Row) => {
        const profile = row.student.studentProfile;
        if (!profile) return "—";
        return contact(
          profile.phone,
          maskPhone(profile.phone),
          // The phone lives on StudentProfile, and the reveal re-reads
          // studentProfile by id — a userId here resolves to "no such record".
          "student",
          profile.id,
          "phone",
          `${displayName(row)}'s phone number`,
        );
      },
    },
    {
      key: "tutor",
      header: "Tutor",
      width: "14rem",
      cell: (row: Row) => (
        <Link href={`/admin/tutors/${row.tutor.id}`}>
          <PersonChip name={row.tutor.displayName} photoUrl={normaliseImageUrl(row.tutor.avatarUrl)} />
        </Link>
      ),
    },
    {
      key: "tutorPhone",
      header: "Tutor phone",
      width: "11rem",
      hideOnMobile: true,
      cell: (row: Row) =>
        contact(
          row.tutor.phone,
          maskPhone(row.tutor.phone),
          "tutor",
          row.tutor.id,
          "phone",
          `${row.tutor.displayName}'s phone number`,
        ),
    },
    {
      key: "tutorEmail",
      header: "Tutor email",
      width: "14rem",
      hideOnMobile: true,
      cell: (row: Row) =>
        contact(
          row.tutor.email,
          maskEmail(row.tutor.email),
          "tutor",
          row.tutor.id,
          "email",
          `${row.tutor.displayName}'s email`,
        ),
    },
    {
      key: "preferredAt",
      header: "Preferred",
      width: "9rem",
      sortable: true,
      cell: (row: Row) => <Timestamp value={row.preferredAt} />,
    },
    {
      key: "notes",
      header: "Student notes",
      width: "14rem",
      // Hidden on a phone: 14rem of free text is the one cell that turns the
      // mobile card into a wall. Status, both dates and the action stay.
      hideOnMobile: true,
      cell: (row: Row) => row.notes || "—",
    },
    {
      key: "status",
      header: "Status",
      width: "10rem",
      sortable: true,
      cell: (row: Row) => <StatusDot tone={statusTone(row.status)} label={statusLabel(row.status)} />,
    },
    {
      // The status change itself, kept in its own column: the dot above is the
      // fact, this is the control, and conflating them loses the tone.
      key: "setStatus",
      header: "Move to",
      width: "11rem",
      cell: (row: Row) => (
        <StatusSelect endpoint={`/admin/api/demo-bookings/${row.id}/`} status={row.status} options={STATUSES} />
      ),
    },
    {
      key: "createdAt",
      header: "Requested",
      width: "7.5rem",
      sortable: true,
      cell: (row: Row) => <Timestamp value={row.createdAt} />,
    },
    // The status PATCH holds `leads.manage` while this page only needs
    // `leads.view`, so the dropdown is dropped for a viewer who cannot use it
    // rather than left on every row to answer 404. Filtered rather than spread
    // in, so the column order and the single primary column cannot drift.
  ].filter((column) => mayManage || column.key !== "setStatus");
}

/**
 * A booked class, as opposed to a request for one.
 *
 * DemoRequest (the ledger above) is what a student asked for. DemoBooking is
 * the class that was actually put in the diary, and it is the row the lifecycle
 * hangs off — a reschedule chain, a cancellation reason, a no-show stamp and
 * the two reminder stamps all live here. They are separate tables joined by
 * `DemoRequest.demoBookingId`, so this is a second ledger rather than more
 * columns on the first.
 */
type BookingRow = CalendarBooking & {
  cancelReason: string | null;
  cancelledAt: Date | null;
  noShowAt: Date | null;
  reminder24SentAt: Date | null;
  reminder1SentAt: Date | null;
  /** The class this one replaced, so the ledger can show the move. */
  rescheduledFrom: { scheduledAt: Date } | null;
};

/** The six enum values, with `no_show` kept visibly apart from `cancelled`. */
const BOOKING_TONE: Record<string, DotTone> = {
  requested: "warn",
  confirmed: "info",
  completed: "ok",
  cancelled: "idle",
  no_show: "danger", // a quality signal, so it paints like a problem
  rescheduled: "idle", // superseded, not failed
};

const BOOKING_LABEL: Record<string, string> = {
  requested: "Requested",
  confirmed: "Confirmed",
  completed: "Held",
  cancelled: "Cancelled",
  no_show: "No-show",
  rescheduled: "Moved",
};

function bookingTone(value: string): DotTone {
  return Object.hasOwn(BOOKING_TONE, value) ? BOOKING_TONE[value]! : "idle";
}

function bookingLabel(value: string): string {
  return Object.hasOwn(BOOKING_LABEL, value) ? BOOKING_LABEL[value]! : value;
}

function personLabel(person: { firstName: string | null; lastName: string | null }, fallback: string): string {
  return [person.firstName, person.lastName].filter(Boolean).join(" ").trim() || fallback;
}

/** `requested` and `confirmed` are the only states anything can be done to. */
const LIVE_BOOKING_STATUSES: ReadonlySet<string> = new Set(["requested", "confirmed"]);

/**
 * Columns for the booked classes.
 *
 * Every column declares a width, none is left to the browser. The Ledger only
 * switches to `table-layout: fixed` when the whole table is budgeted, and a
 * partially-budgeted one crushes the narrow columns to nothing and wraps the
 * action buttons a letter per line. That bug has shipped here once already.
 *
 * No contact details at all, deliberately: the requests ledger above already
 * carries the four of them behind a logged reveal, and a second masked copy
 * here would be two reveal paths to the same value for no extra use.
 */
function buildBookingColumns(now: Date, mayManage: boolean, seesRates: boolean): Array<LedgerColumn<BookingRow>> {
  return [
    {
      key: "scheduledAt",
      header: "When",
      width: "9rem",
      primary: true,
      cell: (row: BookingRow) => <Timestamp value={row.scheduledAt} />,
    },
    { key: "subject", header: "Subject", width: "10rem", cell: (row: BookingRow) => row.subject || "—" },
    {
      key: "student",
      header: "Student",
      width: "11rem",
      cell: (row: BookingRow) => <PersonChip name={personLabel(row.student, "Student")} />,
    },
    {
      key: "tutor",
      header: "Tutor",
      width: "11rem",
      cell: (row: BookingRow) => <PersonChip name={personLabel(row.tutor, "Tutor")} />,
    },
    {
      key: "status",
      header: "Status",
      width: "8rem",
      cell: (row: BookingRow) => (
        <StatusDot tone={bookingTone(row.status)} label={bookingLabel(row.status)} />
      ),
    },
    {
      key: "meet",
      header: "Meet",
      width: "7rem",
      cell: (row: BookingRow) => {
        if (!row.meetLink) return <span style={{ color: "var(--ac-warn)" }}>Missing</span>;
        // The URL itself only for somebody who can work the demo. A Meet link
        // is a door into a live class with a student in it, and `leads.view`
        // is a read-only capability — knowing the link exists is enough.
        return mayManage ? (
          <a href={row.meetLink} target="_blank" rel="noreferrer">
            Join
          </a>
        ) : (
          "Ready"
        );
      },
    },
    {
      key: "history",
      header: "History",
      width: "15rem",
      hideOnMobile: true,
      // Where the lifecycle columns are actually read back. Without this the
      // reason somebody typed into the cancel box is written to a column that
      // nothing on the page ever shows, which is the same as not asking.
      cell: (row: BookingRow) => {
        const notes: string[] = [];
        if (row.rescheduledFrom) notes.push(`Moved from ${istTime(row.rescheduledFrom.scheduledAt)}`);
        // Old student cancels stored the fee in the reason; it is money.rates.
        const reason = seesRates ? row.cancelReason : noteWithoutMoney(row.cancelReason);
        if (reason) notes.push(`Cancelled: ${reason}`);
        else if (row.cancelledAt) notes.push("Cancelled");
        if (row.noShowAt) notes.push("Nobody turned up");
        // The reminder stamps, because this sweep raises a notification rather
        // than an email: if the desk cannot see that the 1h reminder fired,
        // nobody knows whether to chase.
        const reminders = [row.reminder24SentAt && "24h", row.reminder1SentAt && "1h"].filter(Boolean);
        if (reminders.length > 0) notes.push(`Reminded ${reminders.join(" + ")}`);
        return notes.length > 0 ? notes.join(" · ") : "—";
      },
    },
    {
      key: "lifecycle",
      header: "Lifecycle",
      width: "17rem",
      cell: (row: BookingRow) => (
        <DemoRowActions
          bookingId={row.id}
          isLive={LIVE_BOOKING_STATUSES.has(row.status)}
          // Decided here, against the page's single `now`, so the server render
          // and the hydrated one cannot disagree about which buttons to paint.
          hasStarted={row.scheduledAt.getTime() <= now.getTime()}
          hasMeetLink={Boolean(row.meetLink)}
        />
      ),
    },
    // The lifecycle actions all require `leads.manage` while this page needs
    // only `leads.view`, so the column is dropped for a viewer rather than
    // left on every row to answer "you do not have access to do that".
  ].filter((column) => mayManage || column.key !== "lifecycle");
}

/**
 * Gated, at last.
 *
 * This page enforced nothing beyond "is signed in". `AdminShell` calls
 * `requireAdminSession`, which authenticates and redirects — it reads no
 * capability — and it is a CHILD of the returned JSX, so every query on the
 * page had already run by the time it rendered. An under-privileged staff
 * member who typed the URL got the full page; the rail hiding the link was the
 * only thing standing in the way, and hiding is a courtesy, never the boundary.
 *
 * Joins student AND tutor; all four contact details are masked unless the
 * viewer is an owner or a lead.
 */
export default async function AdminDemoBookingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("leads.view");
  const query = await searchParams;

  // Validated against the tone map, so a crafted `?status=<anything>` cannot
  // reach the `where`.
  const status =
    typeof query.status === "string" && Object.hasOwn(STATUS_TONE, query.status) ? query.status : null;
  const where = status ? { status } : {};

  const sort = parseMultiSort(query, SORTABLE_KEYS);
  const page = parsePage(query);
  const orderBy = sort.length > 0 ? toPrismaOrderBy(sort) : [{ createdAt: "desc" as const }];

  let rows: Row[] = [];
  let total = 0;
  let counts: Array<{ status: string; count: number }> = [];
  let loadError: string | null = null;
  let tutorOptions: Array<{ id: string; displayName: string; userId: string | null }> = [];
  let studentOptions: Array<{ id: string; email: string; firstName: string | null; lastName: string | null }> = [];

  try {
    const [found, matching, grouped, tutors, students] = await Promise.all([
      prisma.demoRequest.findMany({
        where,
        orderBy,
        skip: offsetFor(page),
        take: page.pageSize,
        // Never a blanket select: the User row carries a passwordHash, and the
        // Tutor row carries a pile of CMS columns this table has no use for.
        select: {
          id: true,
          subject: true,
          preferredAt: true,
          notes: true,
          status: true,
          createdAt: true,
          student: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              avatarUrl: true,
              studentProfile: { select: { id: true, phone: true, curriculum: true, grade: true } },
            },
          },
          tutor: {
            select: { id: true, displayName: true, avatarUrl: true, phone: true, email: true },
          },
        },
      }),
      // A separate count, not `rows.length`: with a page size of 50 the latter
      // is 50 however many match, and every "N matching" downstream is wrong.
      prisma.demoRequest.count({ where }),
      // Rail counts come from the DB across ALL rows, not from this page's rows.
      prisma.demoRequest.groupBy({ by: ["status"], _count: { _all: true } }),
      // The scheduler's two pickers. Same queries, same shape as before.
      prisma.tutor.findMany({
        where: { deletedAt: null },
        orderBy: { displayName: "asc" },
        select: { id: true, displayName: true, userId: true },
        take: 1000,
      }),
      prisma.user.findMany({
        where: { accountType: "student", deletedAt: null },
        orderBy: [{ firstName: "asc" }, { email: "asc" }],
        select: { id: true, email: true, firstName: true, lastName: true },
        take: 1000,
      }),
    ]);
    rows = found as Row[];
    total = matching;
    counts = grouped.map((entry) => ({ status: entry.status, count: entry._count._all }));
    tutorOptions = tutors;
    studentOptions = students;
  } catch (error) {
    // Matched by CODE (P2021/42P01), so "not migrated here" is the only thing
    // that gets this wording; every other failure keeps its own message.
    loadError = isMissingTableError(error)
      ? "The DemoRequest table does not exist on this environment yet. Run `npx prisma db push --skip-generate --schema database/prisma/schema.prisma` (or deploy) to create it."
      : error instanceof Error
        ? error.message
        : "Could not load demo bookings.";
  }

  // The clock is read ONCE, here, and passed down. A component that calls
  // `new Date()` itself disagrees with the rest of the page under a slow
  // render: the calendar highlights one day as today while the ledger has
  // already decided a class has started.
  const now = new Date();

  /**
   * The booked classes, in their own try/catch rather than the Promise.all
   * above.
   *
   * The Phase 4 lifecycle columns are newer than this page, and on an
   * environment where the migration has not run the DemoBooking query fails
   * while the requests ledger is perfectly fine. One shared catch would have
   * taken both down and shown an operator "this table could not load" for the
   * table that could.
   */
  let bookings: BookingRow[] = [];
  let bookingError: string | null = null;

  try {
    bookings = (await prisma.demoBooking.findMany({
      // A week behind and everything ahead: the week behind is where the
      // no-show and "did it happen" decisions still have to be made.
      where: { scheduledAt: { gte: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000) } },
      orderBy: { scheduledAt: "asc" },
      // No pagination: this ledger shares the page with the requests table, and
      // both reading `?page=` would page one while paging the other.
      take: 100,
      // Named columns on both User relations — a blanket select carries
      // passwordHash, and neither name needs anything else.
      select: {
        id: true,
        subject: true,
        scheduledAt: true,
        status: true,
        meetLink: true,
        cancelReason: true,
        cancelledAt: true,
        noShowAt: true,
        reminder24SentAt: true,
        reminder1SentAt: true,
        rescheduledFrom: { select: { scheduledAt: true } },
        student: { select: { firstName: true, lastName: true } },
        tutor: { select: { firstName: true, lastName: true } },
      },
    })) as BookingRow[];
  } catch (error) {
    bookingError = isMissingTableError(error)
      ? "The demo booking lifecycle columns do not exist on this environment yet. Run `npx prisma db push --skip-generate --schema database/prisma/schema.prisma` (or deploy) to create them."
      : error instanceof Error
        ? error.message
        : "Could not load booked classes.";
  }

  const [showContact, mayManage, mayCreateStudent, seesRates] = await Promise.all([
    canSeeContactDetails(),
    // A non-throwing check, because it decides whether two CONTROLS render: the
    // per-row status dropdown and the scheduler below. Both post to routes that
    // require `leads.manage`, which this page does not.
    can("leads.manage"),
    // The scheduler's "new student" option mints a login: access.manage.
    can("access.manage"),
    can("money.rates"),
  ]);
  const columns = buildColumns(showContact, mayManage);
  const bookingColumns = buildBookingColumns(now, mayManage, seesRates);

  const byStatus = (value: string) => counts.find((entry) => entry.status === value)?.count ?? 0;
  const allCount = counts.reduce((sum, entry) => sum + entry.count, 0);
  // Clicking the active metric clears the filter, and changing the filter drops
  // ?page/?sort — staying on page 7 of a different result set is a bug.
  const filterHref = (value: string) =>
    adminFilterHref(BASE_PATH, { status: status ?? undefined }, "status", value);

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Demand"
        title="Demo bookings"
        description="The week's diary, the classes in it, and every demo a student asked for. Move a class, call one off with a reason, record a no-show, create its Meet link — then work the requests below and book the next one with the scheduler."
      />

      <MetricRail
        metrics={[
          { label: "All requests", value: allCount, href: BASE_PATH, active: !status },
          { label: "New", value: byStatus("new"), href: filterHref("new"), active: status === "new" },
          {
            label: "Contacted",
            value: byStatus("contacted"),
            href: filterHref("contacted"),
            active: status === "contacted",
          },
          {
            label: "Scheduled",
            value: byStatus("scheduled"),
            href: filterHref("scheduled"),
            active: status === "scheduled",
          },
          {
            label: "Completed",
            value: byStatus("completed"),
            href: filterHref("completed"),
            active: status === "completed",
          },
          { label: "Matching filter", value: total },
        ]}
      />

      {/*
        The diary first, the lists after.
        "What does Thursday look like" is not a question a table sorted by
        request date can answer, and it is the one an operator asks before
        confirming anything. Server-rendered — seven CSS grid columns and an
        Intl formatter, no calendar library and no client JavaScript.
      */}
      <Section label="The week ahead">
        {bookingError ? (
          // Short here, in full on the ledger below: the same paragraph printed
          // twice reads as a double render rather than as one explanation.
          <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
            The diary could not be loaded — see the table below.
          </p>
        ) : (
          <DemoCalendar bookings={bookings} now={now} />
        )}
      </Section>

      <Section label="Booked classes">
        <Ledger
          caption="Booked demo classes — the past week and everything ahead"
          columns={bookingColumns}
          rows={bookings}
          getRowKey={(row) => row.id}
          getRowLabel={(row) => `${row.subject} with ${personLabel(row.tutor, "tutor")}`}
          getRowState={(row) =>
            row.status === "no_show"
              ? "danger"
              : row.status === "requested"
                ? "attention"
                : row.status === "completed"
                  ? "done"
                  : row.status === "cancelled" || row.status === "rescheduled"
                    ? "idle"
                    : "active"
          }
          error={bookingError}
          empty={{
            title: "No classes in the diary",
            detail: "Book one with the scheduler at the bottom of this page.",
          }}
        />
      </Section>

      <Ledger
        caption="Demo bookings, newest first"
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        getRowLabel={(row) => displayName(row)}
        getRowState={(row) =>
          row.status === "new"
            ? "attention"
            : row.status === "cancelled"
              ? "danger"
              : row.status === "completed"
                ? "done"
                : "idle"
        }
        multiSort={sort}
        basePath={BASE_PATH}
        query={query}
        total={total}
        pageState={page}
        error={loadError}
        empty={{
          title: status ? "No demo bookings match this filter" : "No demo bookings yet",
          detail: status
            ? "Clear the filter above to see every request."
            : "Requests appear here when a student books a demo from Find a Tutor.",
        }}
      />

      {/*
        Not a list, so not a table: the scheduler is a form and keeps the layout
        kit's surface instead. It sits BELOW the ledger because the requests are
        the work — a form above them pushed every row off the first screen.

        Rendered only for somebody who holds `leads.manage`: POST /admin/api/demos
        requires it and this page does not, so for everyone else the whole form
        was fifteen fields ending in a 404.
      */}
      {mayManage && (
      <ScheduleDemoForm
        canCreateStudent={mayCreateStudent}
        tutors={tutorOptions.map((t) => ({ id: t.id, displayName: t.displayName, hasLogin: Boolean(t.userId) }))}
        students={studentOptions.map((u) => ({
          id: u.id,
          // The picker's hint is a contact detail like any other, and it ships
          // to the browser for every viewer — a thousand raw addresses in the
          // page source would undo the masking the table above applies. The
          // form submits the id, so a masked hint still picks the right person.
          name: [u.firstName, u.lastName].filter(Boolean).join(" ") || maskEmail(u.email),
          email: showContact ? u.email : maskEmail(u.email),
        }))}
      />
      )}
    </AdminShell>
  );
}
