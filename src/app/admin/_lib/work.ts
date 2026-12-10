import "server-only";

import { prisma } from "@/lib/db";
import { onTodaysList, orderWork, startOfDay } from "@/lib/work/queue";

import { isMissingTableError, type StaffContext } from "./access";
import { scopeWhere, withScope } from "./scope";

/** Who is reading: their reach (own/team/all) narrows every shared read below. */
type Viewer = Pick<StaffContext, "scopes" | "staffId" | "reach">;

/**
 * Reading the work queue.
 *
 * Three screens share these loaders — today's list, the Problems queue and the
 * cover desk — so the column list, the person label and the "this table is not
 * here yet" sentence are written once. Three copies of a `select` is how one
 * screen ends up pulling a column the others carefully avoid.
 *
 * Every loader returns its rows AND an error string rather than throwing. A
 * work queue that 500s because the Phase 4 migration has not reached this
 * environment is worse than one that says so: the rest of the console still
 * works, and the operator can see why this part does not.
 */

const PERSON = {
  select: {
    id: true,
    // Named columns. A blanket select on User carries passwordHash.
    user: { select: { username: true, firstName: true, lastName: true } },
  },
} as const;

const WORK_SELECT = {
  id: true,
  type: true,
  title: true,
  notes: true,
  status: true,
  outcome: true,
  priority: true,
  dueAt: true,
  needsHelp: true,
  helpAnsweredAt: true,
  completedAt: true,
  giveBackAt: true,
  createdAt: true,
  leadId: true,
  subjectType: true,
  subjectId: true,
  assignee: PERSON,
  handedFrom: PERSON,
} as const;

export type PersonRef = {
  id: string;
  user: { username: string; firstName: string | null; lastName: string | null };
} | null;

export type WorkRow = {
  id: string;
  type: string;
  title: string;
  notes: string | null;
  status: string;
  outcome: string | null;
  priority: number;
  dueAt: Date | null;
  needsHelp: boolean;
  helpAnsweredAt: Date | null;
  completedAt: Date | null;
  giveBackAt: Date | null;
  createdAt: Date;
  leadId: string | null;
  subjectType: string | null;
  subjectId: string | null;
  assignee: PersonRef;
  handedFrom: PersonRef;
};

export function personLabel(person: PersonRef): string {
  if (!person) return "Nobody";
  const name = [person.user.firstName, person.user.lastName].filter(Boolean).join(" ").trim();
  return name || person.user.username;
}

export function describeLoadError(caught: unknown): string {
  if (isMissingTableError(caught)) {
    return "The work tables are not available on this environment yet. Apply the Phase 4 migration.";
  }
  /**
   * A sentence, not the driver's own words.
   *
   * Anything that is not P2021 used to render `caught.message` verbatim, which
   * puts connection strings, host names and schema details on screen for a
   * failure the reader cannot act on anyway. The real error still reaches the
   * server log, where it is useful.
   */
  console.error("[work] load failed:", caught);
  return "Could not load the work queue. The error has been logged.";
}

/**
 * A staff id that cannot own a row.
 *
 * During the cutover an environment owner signs in with no StaffMember row and
 * `getStaffContext` hands back `env:<username>`. Writing that into
 * `WorkItem.assigneeId` violates the foreign key, so every caller that would
 * assign work to "me" checks this first and says so in words instead.
 */
export function isPlaceholderStaffId(staffId: string): boolean {
  return staffId.startsWith("env:");
}

export type TodayCounts = {
  overdue: number;
  openToday: number;
  needsHelp: number;
  onCover: number;
  doneToday: number;
};

/**
 * Today's list for one person.
 *
 * The query is a superset of what the screen shows and the pure predicate does
 * the final cut, for the same reason the breach sweep re-filters its
 * candidates: the SQL and the rule must not be able to disagree about what
 * "owed today" means, and the rule is the thing under test.
 *
 * No reach clause: these are the viewer's own rows, which every reach includes.
 */
export async function myWorkToday(
  staffId: string,
  now: Date,
): Promise<{ rows: WorkRow[]; counts: TodayCounts; error: string | null }> {
  const empty: TodayCounts = { overdue: 0, openToday: 0, needsHelp: 0, onCover: 0, doneToday: 0 };

  if (isPlaceholderStaffId(staffId)) {
    return {
      rows: [],
      counts: empty,
      error:
        "Your sign-in has no staff record yet, so nothing can be assigned to you. Ask an owner to add you to the staff list.",
    };
  }

  const dayStart = startOfDay(now);

  try {
    const [found, overdue, openToday, needsHelp, onCover, doneToday] = await Promise.all([
      prisma.workItem.findMany({
        where: {
          assigneeId: staffId,
          OR: [{ status: "open" }, { completedAt: { gte: dayStart } }],
        },
        // Nulls sort last on an ascending Postgres index, which is what a
        // dateless item deserves. `orderWork` then lifts the overdue band to
        // the top, which SQL alone cannot express without a CASE.
        orderBy: [{ dueAt: "asc" }, { priority: "asc" }, { createdAt: "asc" }],
        take: 200,
        select: WORK_SELECT,
      }),
      prisma.workItem.count({ where: { assigneeId: staffId, status: "open", dueAt: { lte: now } } }),
      prisma.workItem.count({ where: { assigneeId: staffId, status: "open" } }),
      prisma.workItem.count({ where: { assigneeId: staffId, status: "open", needsHelp: true } }),
      prisma.workItem.count({ where: { assigneeId: staffId, status: "open", giveBackAt: { not: null } } }),
      prisma.workItem.count({ where: { assigneeId: staffId, completedAt: { gte: dayStart } } }),
    ]);

    const rows = (found as WorkRow[]).filter((row) => onTodaysList(row, now));
    return {
      rows: orderWork(rows, now),
      counts: { overdue, openToday, needsHelp, onCover, doneToday },
      error: null,
    };
  } catch (caught) {
    return { rows: [], counts: empty, error: describeLoadError(caught) };
  }
}

/**
 * The Problems queue: everything somebody has raised a hand on.
 *
 * Ordered oldest-first. A problem is a person stuck, so the one that has been
 * waiting longest is the one costing the most, which is the opposite of the
 * newest-first default most tables want.
 *
 * Open items only, and that is what keeps a finished item out of the queue —
 * not a write that lowers the hand. `needsHelp` is history ("this person asked
 * for help"), so recording an outcome leaves it alone: an outcome that cleared
 * it could be undone two minutes later and the raised hand would be gone, with
 * `helpAnsweredAt` stamped as though a lead had replied.
 *
 * Inside the viewer's reach: a team lead answers their team's hands, not the
 * whole floor's.
 */
export async function problemsQueue(
  viewer: Viewer,
  now: Date,
): Promise<{ rows: WorkRow[]; answeredToday: number; error: string | null }> {
  const reach = scopeWhere(viewer, "work");
  try {
    const [rows, answeredToday] = await Promise.all([
      prisma.workItem.findMany({
        where: withScope({ needsHelp: true, status: "open" }, reach),
        orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
        take: 200,
        select: WORK_SELECT,
      }),
      prisma.workItem.count({ where: withScope({ helpAnsweredAt: { gte: startOfDay(now) } }, reach) }),
    ]);
    return { rows: rows as WorkRow[], answeredToday, error: null };
  } catch (caught) {
    return { rows: [], answeredToday: 0, error: describeLoadError(caught) };
  }
}

export type CoverRow = {
  id: string;
  label: string;
  status: string;
  openLeads: number;
  openWork: number;
  /** Rows this person is currently holding for somebody else. */
  covering: number;
};

/**
 * The cover desk: who is holding what, and who could take it.
 *
 * Counted per person with grouped queries rather than a count per staff member,
 * so a team of thirty costs four reads rather than ninety.
 *
 * Every count is inside the viewer's reach, the same rows "Move all work to…"
 * would move for them.
 */
export async function coverSnapshot(
  viewer: Viewer,
  now: Date = new Date(),
): Promise<{ rows: CoverRow[]; dueBack: number; error: string | null }> {
  const leads = scopeWhere(viewer, "demand");
  const work = scopeWhere(viewer, "work");
  try {
    const [staff, leadCounts, workCounts, coveringCounts, dueBackLeads, dueBackWork] = await Promise.all([
      prisma.staffMember.findMany({
        where: { status: "active" },
        orderBy: { createdAt: "asc" },
        take: 100,
        select: { id: true, status: true, user: { select: { username: true, firstName: true, lastName: true } } },
      }),
      prisma.lead.groupBy({ by: ["ownerId"], where: withScope({ closedAt: null }, leads), _count: { _all: true } }),
      prisma.workItem.groupBy({ by: ["assigneeId"], where: withScope({ status: "open" }, work), _count: { _all: true } }),
      prisma.workItem.groupBy({
        by: ["assigneeId"],
        where: withScope({ status: "open", giveBackAt: { not: null } }, work),
        _count: { _all: true },
      }),
      prisma.lead.count({ where: withScope({ giveBackAt: { not: null, lte: now } }, leads) }),
      prisma.workItem.count({ where: withScope({ giveBackAt: { not: null, lte: now } }, work) }),
    ]);

    const leadsBy = new Map(leadCounts.map((entry) => [entry.ownerId, entry._count._all]));
    const workBy = new Map(workCounts.map((entry) => [entry.assigneeId, entry._count._all]));
    const coveringBy = new Map(coveringCounts.map((entry) => [entry.assigneeId, entry._count._all]));

    const rows: CoverRow[] = staff.map((person) => ({
      id: person.id,
      label: personLabel(person),
      status: person.status,
      openLeads: leadsBy.get(person.id) ?? 0,
      openWork: workBy.get(person.id) ?? 0,
      covering: coveringBy.get(person.id) ?? 0,
    }));

    return { rows, dueBack: dueBackLeads + dueBackWork, error: null };
  } catch (caught) {
    return { rows: [], dueBack: 0, error: describeLoadError(caught) };
  }
}

/** Active staff, for the hand-over and move-all selects. Never anybody else. */
export async function activeStaff(): Promise<Array<{ id: string; label: string }>> {
  try {
    const staff = await prisma.staffMember.findMany({
      where: { status: "active" },
      orderBy: { createdAt: "asc" },
      take: 100,
      select: { id: true, user: { select: { username: true, firstName: true, lastName: true } } },
    });
    return staff.map((person) => ({ id: person.id, label: personLabel(person) }));
  } catch {
    // A hand-over control the page cannot populate is simply absent. The queue
    // itself must still render — reading it is the part that cannot break.
    return [];
  }
}
