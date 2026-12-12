import Link from "next/link";
import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";

import { AdminShell } from "../_components/AdminShell";
import { AdminButtonLink, AdminEmptyState, AdminFilterBar, AdminPageHeader, type AdminFilterOption } from "../_components/AdminPrimitives";
import { isMissingTableError, requireCapability } from "../_lib/access";
import { NO_ROWS, scopeWhere, withScope } from "../_lib/scope";
import { MetricRail } from "../_ui/page-shell";
import { Ledger, type LedgerColumn } from "../_ui/ledger";
import { buildHref, offsetFor, parsePage, parseSort } from "../_ui/ledger-state";
import { StatusDot, Timestamp, type SpineState } from "../_ui/marks";

export const dynamic = "force-dynamic";
export const metadata = { title: "Student–tutor pairs | IB Gram Admin" };

const BASE_PATH = "/admin/assignments";
const SORTABLE = ["createdAt", "expiresAt", "sessionsUsed"] as const;
/** ponytail: the no-package list is capped, not paged; page it if it ever passes this. */
const UNPACKAGED_CAP = 200;

type Named = { firstName: string | null; lastName: string | null; username: string };
const nameOf = (user: Named | null) =>
  user ? [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.username : "Account removed";

type Upcoming = { next: Date | null; booked: number };

type PackRow = {
  id: string;
  subject: string | null;
  curriculum: string | null;
  sessionsTotal: number;
  sessionsUsed: number;
  status: string;
  startsAt: Date;
  expiresAt: Date | null;
  createdAt: Date;
  paymentId: string | null;
  assignedById: string | null;
  assignedAt: Date | null;
  student: ({ id: string } & Named) | null;
  tutor: { id: string; displayName: string } | null;
  /** Filled in after the read. */
  assignedByName?: string | null;
  upcoming?: Upcoming;
};

type ChatRow = {
  id: string;
  createdAt: Date;
  lastMessageAt: Date | null;
  status: string;
  student: { id: string } & Named;
  tutorUserId: string;
  tutor: { id: string; displayName: string } | null;
  upcoming: Upcoming;
};

/** How the pair came about, in words. */
function howOf(row: PackRow) {
  if (row.assignedById) {
    return (
      <span style={{ display: "grid", gap: "2px" }}>
        <span style={{ fontWeight: 600 }}>Assigned by {row.assignedByName ?? "IB Gram"}</span>
        {row.assignedAt && (
          <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            <Timestamp value={row.assignedAt} />
          </span>
        )}
      </span>
    );
  }
  return (
    <span style={{ display: "grid", gap: "2px" }}>
      <span style={{ fontWeight: 600 }}>{row.paymentId ? "Paid by the family" : "Bought by the student"}</span>
      <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        <Timestamp value={row.createdAt} />
      </span>
    </span>
  );
}

/** The next class, or a warning that none is booked while there is teaching to do. */
function nextClass(upcoming: Upcoming | undefined, owed: boolean) {
  if (upcoming?.next) {
    return (
      <span style={{ display: "grid", gap: "2px" }}>
        <Timestamp value={upcoming.next} />
        <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          {upcoming.booked} booked ahead
        </span>
      </span>
    );
  }
  return owed ? <StatusDot tone="warn" label="No class booked" /> : <span style={{ color: "var(--ac-ink-3)" }}>—</span>;
}

const studentCell = (student: ({ id: string } & Named) | null) =>
  student ? (
    <Link href={`/admin/students/${student.id}`} style={{ fontWeight: 600, color: "var(--ac-ink)" }}>
      {nameOf(student)}
    </Link>
  ) : (
    <span style={{ color: "var(--ac-ink-3)" }}>Account removed</span>
  );

const tutorCell = (tutor: { id: string; displayName: string } | null) =>
  tutor ? (
    <Link href={`/admin/tutors/${tutor.id}`} style={{ color: "var(--ac-ink)" }}>
      {tutor.displayName}
    </Link>
  ) : (
    <span style={{ color: "var(--ac-ink-3)" }}>No tutor profile</span>
  );

const PACK_COLUMNS: Array<LedgerColumn<PackRow>> = [
  { key: "student", header: "Student", width: "12rem", primary: true, cell: (row) => studentCell(row.student) },
  { key: "tutor", header: "Tutor", width: "11rem", cell: (row) => tutorCell(row.tutor) },
  {
    key: "subject",
    header: "Subject",
    width: "9rem",
    hideOnMobile: true,
    cell: (row) => [row.curriculum, row.subject].filter(Boolean).join(" · ") || "—",
  },
  { key: "how", header: "How", width: "11rem", cell: howOf },
  {
    key: "sessionsUsed",
    header: "Sessions",
    width: "7rem",
    sortable: true,
    cell: (row) => (
      <span style={{ display: "grid", gap: "2px" }}>
        <span className="ac-num tabular-nums">
          {row.sessionsUsed} / {row.sessionsTotal}
        </span>
        <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          {Math.max(0, row.sessionsTotal - row.sessionsUsed)} left
        </span>
      </span>
    ),
  },
  {
    key: "next",
    header: "Next class",
    width: "10rem",
    cell: (row) => nextClass(row.upcoming, row.status === "active" && row.sessionsUsed < row.sessionsTotal),
  },
  {
    key: "expiresAt",
    header: "Period",
    width: "10rem",
    sortable: true,
    hideOnMobile: true,
    cell: (row) => (
      <span style={{ display: "grid", gap: "2px" }}>
        <Timestamp value={row.startsAt} />
        <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          {row.expiresAt ? (
            <>
              to <Timestamp value={row.expiresAt} />
            </>
          ) : (
            "no end date"
          )}
        </span>
      </span>
    ),
  },
  {
    key: "status",
    header: "Status",
    width: "7rem",
    cell: (row) => (
      <StatusDot
        tone={row.status === "active" ? "ok" : "idle"}
        label={row.status === "active" ? "Current" : row.status === "exhausted" ? "Used up" : row.status}
      />
    ),
  },
];

const CHAT_COLUMNS: Array<LedgerColumn<ChatRow>> = [
  { key: "student", header: "Student", width: "12rem", primary: true, cell: (row) => studentCell(row.student) },
  { key: "tutor", header: "Tutor", width: "11rem", cell: (row) => tutorCell(row.tutor) },
  { key: "paired", header: "Paired on", width: "9rem", cell: (row) => <Timestamp value={row.createdAt} /> },
  {
    key: "message",
    header: "Last message",
    width: "9rem",
    hideOnMobile: true,
    cell: (row) => (row.lastMessageAt ? <Timestamp value={row.lastMessageAt} /> : <span style={{ color: "var(--ac-ink-3)" }}>none yet</span>),
  },
  { key: "next", header: "Next class", width: "10rem", cell: (row) => nextClass(row.upcoming, row.status === "active") },
  {
    key: "status",
    header: "Chat",
    width: "7rem",
    cell: (row) => <StatusDot tone={row.status === "active" ? "ok" : "idle"} label={row.status === "active" ? "Open" : "Closed"} />,
  },
];

/**
 * Every student and the tutor who teaches them, in one place.
 *
 * Two ways a pair exists, and both are listed:
 *
 *  - **With a package** (`TuitionPackage`): a family paid at checkout, or an
 *    operator assigned the tutor on "Assign tutor-student". The "How" column
 *    says which, and who assigned it.
 *  - **Without a package**: a permanent chat opened by the pairing panel (or a
 *    checkout that wrote no package). No sessions are counted against these.
 *
 * "Next class" is the question operations actually has about a pair: a current
 * pair with nothing booked is a student waiting on their tutor.
 *
 * Territory: a pair shows when either side is in the viewer's territory, as on
 * the assignment action.
 */
export default async function AssignmentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const viewer = await requireCapability("people.view");
  const query = await searchParams;
  const now = new Date();

  const page = parsePage(query);
  const sort = parseSort(query, SORTABLE);
  const show = query.show === "ended" || query.show === "all" ? query.show : "current";
  const how = query.how === "assigned" || query.how === "paid" ? query.how : null;

  // Either side in territory. Both clauses are null for an unscoped viewer.
  const tutorScope = scopeWhere(viewer, "tutors", now);
  const studentScope = scopeWhere(viewer, "students", now);
  const territory =
    tutorScope || studentScope
      ? {
          OR: [
            { tutor: { is: tutorScope ?? NO_ROWS } },
            { student: { is: { studentProfile: { is: studentScope ?? NO_ROWS } } } },
          ],
        }
      : null;

  let packs: PackRow[] = [];
  let chats: ChatRow[] = [];
  let total = 0;
  let current = 0;
  let assignedCount = 0;
  let paidCount = 0;
  let loadError: string | null = null;

  try {
    const base = withScope({}, territory) as Prisma.TuitionPackageWhereInput;
    const where = withScope(
      {
        ...(show === "current" ? { status: "active" } : show === "ended" ? { status: { not: "active" } } : {}),
        ...(how === "assigned" ? { assignedById: { not: null } } : how === "paid" ? { assignedById: null } : {}),
      },
      territory,
    ) as Prisma.TuitionPackageWhereInput;

    const [found, matching, currentCount, assigned, paid] = await Promise.all([
      prisma.tuitionPackage.findMany({
        where,
        orderBy: sort.key ? [{ [sort.key]: sort.direction }] : [{ createdAt: "desc" }],
        skip: offsetFor(page),
        take: page.pageSize,
        select: {
          id: true,
          subject: true,
          curriculum: true,
          sessionsTotal: true,
          sessionsUsed: true,
          status: true,
          startsAt: true,
          expiresAt: true,
          createdAt: true,
          paymentId: true,
          assignedById: true,
          assignedAt: true,
          // Named columns: a `select`-less User read carries passwordHash.
          student: { select: { id: true, firstName: true, lastName: true, username: true } },
          tutor: { select: { id: true, displayName: true } },
        },
      }),
      prisma.tuitionPackage.count({ where }),
      prisma.tuitionPackage.count({ where: { AND: [base, { status: "active" }] } }),
      prisma.tuitionPackage.count({ where: { AND: [base, { status: "active", assignedById: { not: null } }] } }),
      prisma.tuitionPackage.count({ where: { AND: [base, { status: "active", assignedById: null }] } }),
    ]);
    packs = found;
    total = matching;
    current = currentCount;
    assignedCount = assigned;
    paidCount = paid;

    // Who assigned each: no foreign key on `assignedById`, so a second read.
    const actorIds = [...new Set(packs.map((row) => row.assignedById).filter(Boolean))] as string[];
    const actors = actorIds.length
      ? await prisma.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, firstName: true, lastName: true, username: true },
        })
      : [];
    const actorName = new Map(actors.map((row) => [row.id, nameOf(row)]));

    const ahead = packs.length
      ? await prisma.teachingSession.groupBy({
          by: ["packageId"],
          where: { packageId: { in: packs.map((row) => row.id) }, status: "scheduled", scheduledAt: { gte: now } },
          _min: { scheduledAt: true },
          _count: { _all: true },
        })
      : [];
    const upcomingByPack = new Map(ahead.map((row) => [row.packageId, { next: row._min.scheduledAt, booked: row._count._all }]));
    packs = packs.map((row) => ({
      ...row,
      assignedByName: row.assignedById ? (actorName.get(row.assignedById) ?? null) : null,
      upcoming: upcomingByPack.get(row.id) ?? { next: null, booked: 0 },
    }));

    /**
     * Pairs with no package: permanent chats. Shown only on the "Current" and
     * "All" views and not under a "How" filter, since they were neither paid
     * for nor assigned as a package.
     */
    if (show !== "ended" && !how) {
      const conversations = await prisma.conversation.findMany({
        where: { permanent: true },
        orderBy: { createdAt: "desc" },
        take: UNPACKAGED_CAP,
        select: {
          id: true,
          createdAt: true,
          lastMessageAt: true,
          status: true,
          tutorId: true,
          student: { select: { id: true, firstName: true, lastName: true, username: true } },
        },
      });
      const tutorUserIds = [...new Set(conversations.map((row) => row.tutorId))];
      const studentIds = [...new Set(conversations.map((row) => row.student.id))];
      const [tutorRows, packaged, inScopeStudents] = await Promise.all([
        prisma.tutor.findMany({
          where: { userId: { in: tutorUserIds } },
          select: { id: true, userId: true, displayName: true },
        }),
        prisma.tuitionPackage.findMany({
          where: { studentId: { in: studentIds } },
          select: { studentId: true, tutorId: true },
        }),
        studentScope
          ? prisma.studentProfile.findMany({
              where: withScope({ userId: { in: studentIds } }, studentScope) as Prisma.StudentProfileWhereInput,
              select: { userId: true },
            })
          : null,
      ]);
      const inScopeTutors = tutorScope
        ? new Set(
            (
              await prisma.tutor.findMany({
                where: withScope({ userId: { in: tutorUserIds } }, tutorScope) as Prisma.TutorWhereInput,
                select: { userId: true },
              })
            ).map((row) => row.userId),
          )
        : null;
      const studentsInScope = inScopeStudents ? new Set(inScopeStudents.map((row) => row.userId)) : null;
      const tutorByUser = new Map(tutorRows.map((row) => [row.userId, row]));
      const hasPackage = new Set(packaged.map((row) => `${row.studentId}:${row.tutorId}`));

      const pairs = conversations.filter((row) => {
        const tutor = tutorByUser.get(row.tutorId);
        if (tutor && hasPackage.has(`${row.student.id}:${tutor.id}`)) return false;
        if (!territory) return true;
        return Boolean(inScopeTutors?.has(row.tutorId) || studentsInScope?.has(row.student.id));
      });

      const tutorIds = pairs.map((row) => tutorByUser.get(row.tutorId)?.id).filter(Boolean) as string[];
      const sessions = tutorIds.length
        ? await prisma.teachingSession.findMany({
            where: {
              tutorId: { in: tutorIds },
              studentId: { in: pairs.map((row) => row.student.id) },
              status: "scheduled",
              scheduledAt: { gte: now },
            },
            orderBy: { scheduledAt: "asc" },
            select: { tutorId: true, studentId: true, scheduledAt: true },
            take: 2000,
          })
        : [];
      const upcomingByPair = new Map<string, Upcoming>();
      for (const session of sessions) {
        const key = `${session.studentId}:${session.tutorId}`;
        const seen = upcomingByPair.get(key);
        upcomingByPair.set(key, { next: seen?.next ?? session.scheduledAt, booked: (seen?.booked ?? 0) + 1 });
      }

      chats = pairs.map((row) => {
        const tutor = tutorByUser.get(row.tutorId) ?? null;
        return {
          id: row.id,
          createdAt: row.createdAt,
          lastMessageAt: row.lastMessageAt,
          status: row.status,
          student: row.student,
          tutorUserId: row.tutorId,
          tutor: tutor ? { id: tutor.id, displayName: tutor.displayName } : null,
          upcoming: (tutor && upcomingByPair.get(`${row.student.id}:${tutor.id}`)) || { next: null, booked: 0 },
        };
      });
    }
  } catch (error) {
    loadError = isMissingTableError(error)
      ? "The package tables are not available on this environment yet."
      : error instanceof Error
        ? error.message
        : "Could not load the pairs.";
  }

  const showFilters: AdminFilterOption[] = (["current", "ended", "all"] as const).map((value) => ({
    label: value === "current" ? "Current" : value === "ended" ? "Ended" : "All",
    href: buildHref(BASE_PATH, query, { show: value === "current" ? null : value, page: null }),
    active: show === value,
  }));
  const howFilters: AdminFilterOption[] = [
    { label: "Any way", href: buildHref(BASE_PATH, query, { how: null, page: null }), active: !how },
    {
      label: "Assigned by IB Gram",
      href: buildHref(BASE_PATH, query, { how: "assigned", page: null }),
      active: how === "assigned",
    },
    { label: "Paid by the family", href: buildHref(BASE_PATH, query, { how: "paid", page: null }), active: how === "paid" },
  ];

  const spine = (row: PackRow): SpineState =>
    row.status !== "active"
      ? "idle"
      : row.upcoming?.next || row.sessionsUsed >= row.sessionsTotal
        ? "active"
        : "attention";

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="People"
        title="Student–tutor pairs"
        description="Who teaches whom — every pair a family paid for, every pair IB Gram assigned, and every pair made without a package. A current pair with no class booked is a student waiting on their tutor."
        actions={<AdminButtonLink href="/admin/accounts#assign">Assign a tutor</AdminButtonLink>}
      />

      <MetricRail
        metrics={[
          { label: "Current pairs (package)", value: current, href: BASE_PATH },
          { label: "Assigned by IB Gram", value: assignedCount, href: `${BASE_PATH}?how=assigned` },
          { label: "Paid by the family", value: paidCount, href: `${BASE_PATH}?how=paid` },
          { label: "Without a package", value: chats.length },
        ]}
      />

      <AdminFilterBar filters={showFilters} />
      <AdminFilterBar filters={howFilters} />

      {loadError ? (
        <AdminEmptyState title="Pairs unavailable" detail={loadError} />
      ) : (
        <>
          <Ledger
            caption="Pairs with a package — paid or assigned"
            columns={PACK_COLUMNS}
            rows={packs}
            getRowKey={(row) => row.id}
            getRowLabel={(row) => nameOf(row.student)}
            getRowState={spine}
            basePath={BASE_PATH}
            query={query}
            sort={sort}
            total={total}
            pageState={page}
            empty={{
              title: "No pairs match this filter",
              detail: "A pair appears here when a family pays for a tutor or when you assign one on Assign tutor-student.",
            }}
          />

          {show !== "ended" && !how && (
            <div className="mt-8">
              <h2 className="mb-1 text-[length:var(--ac-text-lg)] font-semibold" style={{ color: "var(--ac-ink)" }}>
                Paired without a package
              </h2>
              <p className="mb-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                Students and tutors joined by a permanent chat (the pairing panel on Assign tutor-student) with no
                package behind them, so no sessions are counted. Assign a package to start counting them.
              </p>
              <Ledger
                caption="Pairs without a package"
                columns={CHAT_COLUMNS}
                rows={chats}
                getRowKey={(row) => row.id}
                getRowLabel={(row) => nameOf(row.student)}
                getRowState={(row) => (row.status !== "active" ? "idle" : row.upcoming.next ? "active" : "attention")}
                empty={{ title: "No pairs without a package", detail: "Every paired student has a package." }}
              />
            </div>
          )}
        </>
      )}
    </AdminShell>
  );
}
