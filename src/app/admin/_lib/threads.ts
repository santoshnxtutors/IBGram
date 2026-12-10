import "server-only";

import { prisma } from "@/lib/db";
import { PARENT_ROLES, normaliseRole } from "@/lib/student/family";

import { maskEmail } from "./masking";
import {
  CAP_SEND,
  SLA_BREACH_MINUTES,
  SLA_DUE_MINUTES,
  canRead,
  isPrivilegedRead,
  isThreadKind,
  sendRefusal,
  slaBand,
  unansweredMinutes,
  visibleParticipants,
  type ParticipantLike,
  type SlaBand,
  type ThreadKind,
  type Viewer,
} from "@/lib/threads/types";

import { getStaffContext, isMissingTableError } from "./access";
import { recordAccess } from "./audit";

/**
 * Reading threads, for the three admin surfaces in Phase 7.
 *
 * Every loader here returns `{ rows, error }` and never throws. That is not
 * politeness: the `Thread` tables ship before their migration runs, and a
 * loader that lets P2021 escape takes down every admin page that imports it —
 * which has happened in this project once already. `isMissingTableError`
 * matches on the Prisma code and the SQLSTATE, never on message text.
 *
 * Filters are GET params, as on `/admin/leads`: a filtered inbox is a URL you
 * can paste to a colleague, and it works without client JavaScript.
 *
 * The SLA rules are not restated here. `unansweredMinutes`, `slaBand` and the
 * two minute constants come from `@/lib/threads/types`, so the badge, the
 * filter and the sort cannot drift apart and start disagreeing about whether a
 * thread is late.
 */

export const MIGRATION_PENDING =
  "Conversations are not available on this environment yet — the Phase 7 thread migration has not been run.";

/** One screenful and then some, like the notifications inbox. */
export const THREAD_LIMIT = 200;

function describeError(error: unknown, fallback: string): string {
  if (isMissingTableError(error)) return MIGRATION_PENDING;
  return error instanceof Error ? error.message : fallback;
}

/** A GET param that may legitimately arrive repeated. */
function one(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0]?.trim() ?? "";
  return value?.trim() ?? "";
}

/* -------------------------------------------------------------------------- */
/* Who is asking                                                              */
/* -------------------------------------------------------------------------- */

export type AdminViewer = { viewer: Viewer; staffId: string; userId: string; username: string };

/**
 * The signed-in staff member as the contract's `Viewer`.
 *
 * `capabilities` is handed over as the plain string set the contract expects,
 * so `visibleParticipants` and `canRead` decide on a grant rather than on a
 * role name — and this module stays the only place that knows both shapes.
 */
export async function adminViewer(): Promise<AdminViewer | null> {
  const ctx = await getStaffContext();
  if (!ctx) return null;
  return {
    staffId: ctx.staffId,
    userId: ctx.userId,
    username: ctx.username,
    viewer: {
      kind: "staff",
      userId: ctx.userId,
      staffId: ctx.staffId,
      capabilities: new Set<string>(ctx.capabilities),
    },
  };
}

/**
 * The cutover owner signs in with a synthetic `env:<username>` id and has no
 * `User` row, so they cannot be a thread participant: the foreign key would
 * refuse the insert. Refused in words instead of as raw driver text.
 */
export function isPlaceholderUserId(userId: string): boolean {
  return userId.startsWith("env:");
}

/* -------------------------------------------------------------------------- */
/* Filters                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Re-exported from `./threads-shared`, which carries no `server-only`.
 *
 * A client component importing any VALUE from this file pulls `server-only`
 * into a browser bundle, and webpack then refuses the whole module graph —
 * which does not break one page, it breaks **every page under `/admin`**,
 * because they share that compilation. It happened: six Phase 7 pages and the
 * console itself returned HTTP 500 while typecheck, lint and 2,631 tests were
 * all green, because the rule being broken is a bundler boundary that exists
 * only at build time.
 *
 * So the pure constants live next door and are re-exported here. Server code
 * keeps importing from one place; a client component imports
 * `./threads-shared` directly.
 */
export {
  AUDIENCE_LABELS,
  AUDIENCE_TYPES,
  USER_STATUSES,
  isAudienceType,
  type AudienceFilter,
  type AudienceType,
  type PersonOption,
  type ThreadFilters,
  type ThreadSort,
} from "./threads-shared";

// Re-exporting does not bring a name into THIS module's scope, and the
// functions below use all of these. Imported separately for that reason.
import {
  AUDIENCE_TYPES,
  USER_STATUSES,
  isAudienceType,
  type AudienceFilter,
  type AudienceType,
  type PersonOption,
  type ThreadFilters,
  type ThreadSort,
} from "./threads-shared";

export const EMPTY_FILTERS: ThreadFilters = {
  kind: null,
  participant: "",
  city: "",
  sla: null,
  unanswered: null,
  sort: "recent",
};

function isSlaBand(value: string): value is SlaBand {
  return value === "fresh" || value === "due" || value === "breached";
}

export function parseThreadFilters(
  query: Record<string, string | string[] | undefined>,
): ThreadFilters {
  const kind = one(query.kind);
  const sla = one(query.sla);
  const unanswered = Number.parseInt(one(query.unanswered), 10);

  return {
    kind: isThreadKind(kind) ? kind : null,
    participant: one(query.who).slice(0, 80),
    city: one(query.city).slice(0, 80),
    sla: isSlaBand(sla) ? sla : null,
    unanswered: Number.isFinite(unanswered) && unanswered > 0 ? unanswered : null,
    sort: one(query.sort) === "waiting" ? "waiting" : "recent",
  };
}

/** True when anything is narrowing the list — drives the empty state's wording. */
export function hasActiveFilter(filters: ThreadFilters): boolean {
  return Boolean(
    filters.kind || filters.participant || filters.city || filters.sla || filters.unanswered,
  );
}

/**
 * The window a thread's `createdAt` must fall in to sit in an SLA band.
 *
 * Derived from the contract's constants rather than typed in minutes here, so
 * the filter and the badge are the same rule. Expressed as a `createdAt` range
 * because an unanswered thread's age IS now minus createdAt — the same
 * arithmetic `unansweredMinutes` does, pushed into the index.
 */
/**
 * "This user is in that city", as a `User` where-clause.
 *
 * There is no city on `User`, and the two profiles do not agree on where it
 * lives: a student's is the plain `StudentProfile.city` string, while a
 * tutor's is a row per place they teach in — `TutorLocation.cityName`, which
 * is the denormalised copy that exists so a city filter does not have to join
 * through `City`. A tutor can serve several cities, so `some` is correct and
 * not a convenience.
 *
 * Asking only one of the two is the live failure mode: filtering on
 * `tutorProfile` alone silently hides every student.
 */
function cityClause(city: string): Record<string, unknown> {
  const contains = { contains: city, mode: "insensitive" as const };
  return {
    OR: [
      { tutorProfile: { locations: { some: { cityName: contains } } } },
      { studentProfile: { city: contains } },
    ],
  };
}

function slaWindow(band: SlaBand, now: Date): { gt?: Date; lte?: Date } {
  const at = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
  if (band === "breached") return { lte: at(SLA_BREACH_MINUTES) };
  if (band === "due") return { gt: at(SLA_BREACH_MINUTES), lte: at(SLA_DUE_MINUTES) };
  return { gt: at(SLA_DUE_MINUTES) };
}

/**
 * Prisma `where` for the inbox.
 *
 * Exported for its test: it is the one piece of this module that is a pure
 * function of the filters, and it is where a wrong clause would silently show
 * an operator somebody else's conversations.
 */
export function threadWhere(filters: ThreadFilters, now: Date): Record<string, unknown> {
  const where: Record<string, unknown> = {};

  if (filters.kind) where.kind = filters.kind;

  if (filters.participant) {
    const contains = { contains: filters.participant, mode: "insensitive" as const };
    where.participants = {
      some: {
        leftAt: null,
        user: {
          OR: [
            { firstName: contains },
            { lastName: contains },
            { username: contains },
            { email: contains },
          ],
        },
      },
    };
  }

  if (filters.city) {
    where.AND = [
      ...((where.AND as unknown[]) ?? []),
      { participants: { some: { leftAt: null, user: cityClause(filters.city) } } },
    ];
  }

  // An SLA band and an "unanswered for N" filter both mean "a support thread
  // nobody has replied to yet". Without those three gates the band would also
  // colour threads that were answered an hour after they arrived.
  if (filters.sla || filters.unanswered !== null) {
    const createdAt: Record<string, Date> = {};
    if (filters.sla) Object.assign(createdAt, slaWindow(filters.sla, now));
    if (filters.unanswered !== null) {
      const cutoff = new Date(now.getTime() - filters.unanswered * 60_000);
      // Both filters narrow; the tighter cutoff wins.
      if (!createdAt.lte || cutoff < createdAt.lte) createdAt.lte = cutoff;
    }
    where.AND = [
      ...((where.AND as unknown[]) ?? []),
      { kind: "support", status: "active", firstStaffReplyAt: null, createdAt },
    ];
  }

  return where;
}

/* -------------------------------------------------------------------------- */
/* The inbox                                                                  */
/* -------------------------------------------------------------------------- */

export type ThreadParticipantRow = ParticipantLike & {
  id: string;
  role: string;
  invisible: boolean;
  leftAt: Date | null;
  acknowledgedAt: Date | null;
  lastReadAt: Date | null;
  name: string;
  email: string;
  city: string | null;
};

export type ThreadRow = {
  id: string;
  kind: string;
  subject: string | null;
  status: string;
  permanent: boolean;
  lastMessageAt: Date | null;
  firstStaffReplyAt: Date | null;
  createdAt: Date;
  messageCount: number;
  participants: ThreadParticipantRow[];
  /** From the contract, so the badge and the filter agree. */
  waitingMinutes: number | null;
  sla: SlaBand | null;
};

export type ThreadList = {
  rows: ThreadRow[];
  total: number;
  byKind: Record<ThreadKind, number>;
  breached: number;
  error: string | null;
};

/**
 * Enough of a `User` to name them and say where they are.
 *
 * `locations` is taken one row deep: the city is for a column in a queue, and
 * a tutor who teaches in six cities does not need all six fetched to render
 * one cell.
 */
const PERSON_SELECT = {
  firstName: true,
  lastName: true,
  username: true,
  email: true,
  tutorProfile: { select: { locations: { select: { cityName: true }, take: 1 } } },
  studentProfile: { select: { city: true } },
} as const;

const PARTICIPANT_SELECT = {
  select: {
    id: true,
    userId: true,
    role: true,
    invisible: true,
    leftAt: true,
    lastReadAt: true,
    acknowledgedAt: true,
    user: { select: PERSON_SELECT },
  },
} as const;

type RawParticipant = {
  id: string;
  userId: string;
  role: string;
  invisible: boolean;
  leftAt: Date | null;
  lastReadAt: Date | null;
  acknowledgedAt: Date | null;
  user: PersonRow;
};

type PersonRow = {
  firstName: string | null;
  lastName: string | null;
  username: string;
  email: string;
  tutorProfile: { locations: Array<{ cityName: string }> } | null;
  studentProfile: { city: string } | null;
};

/** Where this person is, from whichever profile has an answer. */
function cityOf(user: PersonRow): string | null {
  return user.tutorProfile?.locations[0]?.cityName ?? user.studentProfile?.city ?? null;
}

export function personName(user: {
  firstName: string | null;
  lastName: string | null;
  username: string;
}): string {
  const full = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return full || user.username;
}

function toParticipant(row: RawParticipant): ThreadParticipantRow {
  return {
    id: row.id,
    userId: row.userId,
    role: row.role,
    invisible: row.invisible,
    leftAt: row.leftAt,
    lastReadAt: row.lastReadAt,
    acknowledgedAt: row.acknowledgedAt,
    name: personName(row.user),
    /**
     * Masked at the source, because this object crosses into the browser.
     *
     * The participant list is handed to `ThreadsShell`, a client component.
     * React serialises a client component's props into the RSC payload
     * whatever the component renders — so a raw address here lands in the page
     * source of every thread an operator opens, invisible on screen and
     * perfectly readable in devtools. Nothing in the admin tree displays this
     * field, so masking costs nothing and removes the leak entirely.
     *
     * `/admin/broadcasts/[id]` keeps its own `canSeeContactDetails()` check
     * because that page genuinely shows addresses, and it builds
     * `BroadcastRecipient` by a different path.
     */
    email: maskEmail(row.user.email),
    city: cityOf(row.user),
  };
}

/**
 * Longest-unanswered first.
 *
 * A pure comparator over the contract's `waitingMinutes`, so "waiting" means
 * exactly what the badge means. Threads nobody is waiting on (`null`) sort
 * last and keep their newest-first order among themselves — they have no
 * position in a queue they are not in.
 *
 * ponytail: reorders the fetched window, not the whole table. The query fetches
 * oldest-first when this sort is asked for, so the longest-waiting threads are
 * guaranteed to be inside the window; if the window ever has to grow past
 * THREAD_LIMIT, this becomes a SQL `ORDER BY`.
 */
export function byWaitingLongestFirst(a: ThreadRow, b: ThreadRow): number {
  if (a.waitingMinutes === null && b.waitingMinutes === null) {
    return (b.lastMessageAt ?? b.createdAt).getTime() - (a.lastMessageAt ?? a.createdAt).getTime();
  }
  if (a.waitingMinutes === null) return 1;
  if (b.waitingMinutes === null) return -1;
  return b.waitingMinutes - a.waitingMinutes;
}

const ZERO_BY_KIND: Record<ThreadKind, number> = { tutoring: 0, support: 0, team: 0, broadcast: 0, family: 0 };

export async function listThreads(
  filters: ThreadFilters,
  now: Date = new Date(),
): Promise<ThreadList> {
  const where = threadWhere(filters, now);

  try {
    const [rows, total, grouped, breached] = await Promise.all([
      prisma.thread.findMany({
        where,
        orderBy:
          filters.sort === "waiting"
            ? [{ createdAt: "asc" }]
            : [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
        take: THREAD_LIMIT,
        select: {
          id: true,
          kind: true,
          subject: true,
          status: true,
          permanent: true,
          lastMessageAt: true,
          firstStaffReplyAt: true,
          createdAt: true,
          participants: PARTICIPANT_SELECT,
          _count: { select: { messages: true } },
        },
      }),
      prisma.thread.count({ where }),
      prisma.thread.groupBy({ by: ["kind"], _count: { _all: true } }),
      prisma.thread.count({
        where: threadWhere({ ...EMPTY_FILTERS, sla: "breached" }, now),
      }),
    ]);

    const byKind = { ...ZERO_BY_KIND };
    for (const entry of grouped) {
      if (isThreadKind(entry.kind)) byKind[entry.kind] = entry._count._all;
    }

    const mapped: ThreadRow[] = rows.map((row) => {
      const waitingMinutes = unansweredMinutes(row, now);
      return {
        id: row.id,
        kind: row.kind,
        subject: row.subject,
        status: row.status,
        permanent: row.permanent,
        lastMessageAt: row.lastMessageAt,
        firstStaffReplyAt: row.firstStaffReplyAt,
        createdAt: row.createdAt,
        messageCount: row._count.messages,
        participants: row.participants.map(toParticipant),
        waitingMinutes,
        sla: slaBand(waitingMinutes),
      };
    });

    if (filters.sort === "waiting") mapped.sort(byWaitingLongestFirst);

    return { rows: mapped, total, byKind, breached, error: null };
  } catch (error) {
    return {
      rows: [],
      total: 0,
      byKind: { ...ZERO_BY_KIND },
      breached: 0,
      error: describeError(error, "Could not load conversations."),
    };
  }
}

/* -------------------------------------------------------------------------- */
/* One thread                                                                 */
/* -------------------------------------------------------------------------- */

export type ThreadMessage = {
  id: string;
  kind: string;
  body: string;
  senderId: string;
  /** Set on a photo, file or voice note; the file itself is served to the people in the thread only. */
  attachmentName: string | null;
  senderName: string;
  deletedAt: Date | null;
  createdAt: Date;
};

export type ThreadDetail = {
  thread: ThreadRow;
  /**
   * What the STUDENT or TUTOR would see — `visibleParticipants` evaluated for
   * this viewer. The detail page shows it beside `all` so an operator can see
   * at a glance whether their own observation is hidden.
   */
  visible: ThreadParticipantRow[];
  /** Every current row, invisible observers included. */
  all: ThreadParticipantRow[];
  messages: ThreadMessage[];
  /** True when this read SHOULD have been logged — the viewer is not a visible party. */
  privileged: boolean;
  /**
   * True only when the `AccessLog` row was actually written.
   *
   * Separate from `privileged` because the page tells the operator which one
   * happened, and somebody who believes they are logged behaves differently
   * from somebody who knows they are not.
   */
  logged: boolean;
  mayJoin: boolean;
  maySend: boolean;
};

/** How many messages a detail view shows. The thread UI paginates; this does not. */
export const MESSAGE_WINDOW = 50;

/**
 * Load a thread for an admin, and log the read when it is a privileged one.
 *
 * The log is the point. The capability decides whether the read is allowed;
 * the `AccessLog` row decides whether it is accountable, and those are not the
 * same question — it is the same split that `/admin/logs/reveals` makes for a
 * phone number, and reading a parent's conversation is at least as sensitive.
 *
 * `isPrivilegedRead` from the contract decides when to write. A tutor reading
 * their own thread, or a staff member reading a thread they visibly joined, is
 * ordinary use; logging those would bury the one read that matters under
 * thousands that do not.
 */
export async function loadThreadForAdmin(
  id: string,
): Promise<{ detail: ThreadDetail | null; error: string | null }> {
  const me = await adminViewer();
  if (!me) return { detail: null, error: null };

  try {
    const row = await prisma.thread.findUnique({
      where: { id },
      select: {
        id: true,
        kind: true,
        subject: true,
        status: true,
        permanent: true,
        lastMessageAt: true,
        firstStaffReplyAt: true,
        createdAt: true,
        participants: PARTICIPANT_SELECT,
        _count: { select: { messages: true } },
        messages: {
          orderBy: { createdAt: "desc" },
          take: MESSAGE_WINDOW,
          select: {
            id: true,
            kind: true,
            body: true,
            senderId: true,
            attachmentName: true,
            deletedAt: true,
            createdAt: true,
            sender: { select: { firstName: true, lastName: true, username: true } },
          },
        },
      },
    });
    if (!row) return { detail: null, error: null };

    const all = row.participants.map(toParticipant);
    // The contract decides who is visible, and `canRead` decides whether this
    // viewer may be here at all. Both are tested in
    // `src/lib/threads/__tests__/participants.test.ts`; this calls them rather
    // than restating the rule.
    if (!canRead(row, all, me.viewer)) return { detail: null, error: null };

    const privileged = isPrivilegedRead(all, me.viewer);
    // The OUTCOME of the write, not the decision to attempt it.
    const logged =
      privileged &&
      (await recordAccess({
        kind: "thread.read",
        outcome: "ok",
        userId: isPlaceholderUserId(me.userId) ? null : me.userId,
        meta: {
          threadId: row.id,
          threadKind: row.kind,
          staffId: me.staffId,
          actorUsername: me.username,
          // Who was read, not just what — the question an access review asks.
          subjectUserIds: all.filter((p) => !p.invisible).map((p) => p.userId),
          observing: all.some((p) => p.userId === me.userId && p.invisible),
        },
      }));

    const waitingMinutes = unansweredMinutes(row, new Date());
    const thread: ThreadRow = {
      id: row.id,
      kind: row.kind,
      subject: row.subject,
      status: row.status,
      permanent: row.permanent,
      lastMessageAt: row.lastMessageAt,
      firstStaffReplyAt: row.firstStaffReplyAt,
      createdAt: row.createdAt,
      messageCount: row._count.messages,
      participants: all,
      waitingMinutes,
      sla: slaBand(waitingMinutes),
    };

    /**
     * What the customer sees.
     *
     * Evaluated for a PLAIN USER viewer, not for `me`: a `convos.view` holder
     * is shown every row by rule 2 of the contract, so asking the contract
     * about myself would answer "everything" and the page would claim the
     * student can see the invisible observer. Asking it about the student is
     * the question the page is actually putting on screen.
     */
    const subject = all.find((p) => p.role !== "staff" && p.role !== "observer");
    const asCustomer = subject
      ? visibleParticipants(all, { kind: "user", userId: subject.userId })
      : [];

    return {
      detail: {
        thread,
        visible: asCustomer,
        all,
        messages: row.messages
          .map((message) => ({
            id: message.id,
            kind: message.kind,
            body: message.body,
            senderId: message.senderId,
            attachmentName: message.attachmentName,
            senderName: personName(message.sender),
            deletedAt: message.deletedAt,
            createdAt: message.createdAt,
          }))
          .reverse(),
        privileged,
        logged,
        mayJoin:
          row.kind === "tutoring" &&
          row.status === "active" &&
          me.viewer.kind === "staff" &&
          me.viewer.capabilities.has(CAP_SEND) &&
          !all.some((p) => p.userId === me.userId && !p.leftAt && !p.invisible),
        maySend: sendRefusal(row, all, me.viewer) === null,
      },
      error: null,
    };
  } catch (error) {
    return { detail: null, error: describeError(error, "Could not load that conversation.") };
  }
}

/* -------------------------------------------------------------------------- */
/* People pickers                                                             */
/* -------------------------------------------------------------------------- */

export function parseAudience(
  query: Record<string, string | string[] | undefined>,
): AudienceFilter {
  const type = one(query.audience);
  const status = one(query.status);
  return {
    type: isAudienceType(type) ? type : "student",
    city: one(query.city).slice(0, 80),
    status: (USER_STATUSES as readonly string[]).includes(status) ? status : "active",
  };
}

/**
 * Every stored spelling of the parent and guardian roles, for `audienceWhere`.
 *
 * `role` is free text and an import writes "Parent". A relation filter cannot
 * trim or lower-case, so the clause lists each stored spelling that reads as
 * parent or guardian the way family.ts reads it. The preview and the send both
 * call this, so they read the roles the same way.
 */
export async function parentRoleSpellings(): Promise<string[]> {
  const rows = await prisma.familyMember.groupBy({ by: ["role"] });
  return rows.map((row) => row.role).filter((role) => PARENT_ROLES.includes(normaliseRole(role)));
}

/**
 * Prisma `where` for a broadcast's audience.
 *
 * Exported for its test, and for the same reason as `threadWhere`: this clause
 * decides who receives a message that cannot be recalled, so it is a pure
 * function somebody can read and assert on. `parentSpellings` is what
 * `parentRoleSpellings()` returned.
 *
 * `deletedAt: null` is not optional — a soft-deleted account must never be
 * emailed, and leaving it off is how a deletion request turns into a
 * complaint.
 */
export function audienceWhere(filter: AudienceFilter, parentSpellings: readonly string[]): Record<string, unknown> {
  const where: Record<string, unknown> = {
    deletedAt: null,
    status: filter.status as "active" | "invited" | "suspended",
  };
  const parents = { familyMemberships: { some: { role: { in: [...parentSpellings] }, leftAt: null } } };

  if (filter.type === "student") where.accountType = "student";
  else if (filter.type === "tutor") where.accountType = "tutor";
  else if (filter.type === "parent") Object.assign(where, parents);
  else {
    where.OR = [{ accountType: { in: ["student", "tutor"] } }, parents];
  }

  // ANDed rather than merged: `filter.type === "all"` already owns `OR`, and
  // writing the city into the same key would replace the audience with the
  // city — which would send to every city-matching account of any type.
  if (filter.city) where.AND = [cityClause(filter.city)];

  return where;
}

export type Audience = {
  count: number;
  /** A handful of names, so the operator can see WHO before they send. */
  sample: PersonOption[];
  error: string | null;
};

export const AUDIENCE_SAMPLE = 8;

/** Resolve an audience to a count and a sample, without sending anything. */
export async function resolveAudience(filter: AudienceFilter): Promise<Audience> {
  try {
    const where = audienceWhere(filter, await parentRoleSpellings());
    const [count, sample] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        take: AUDIENCE_SAMPLE,
        orderBy: { createdAt: "desc" },
        select: { id: true, accountType: true, ...PERSON_SELECT },
      }),
    ]);

    return {
      count,
      sample: sample.map((user) => ({
        userId: user.id,
        name: personName(user),
        email: maskEmail(user.email),
        kind: user.accountType ?? "parent",
        city: cityOf(user),
      })),
      error: null,
    };
  } catch (error) {
    return { count: 0, sample: [], error: describeError(error, "Could not resolve the audience.") };
  }
}

/**
 * Students, tutors and parents matching a search, for the support-thread
 * opener. Capped, because this is a picker and not an export.
 */
export async function findPeople(term: string, limit = 12): Promise<PersonOption[]> {
  const trimmed = term.trim();
  if (trimmed.length < 2) return [];
  const contains = { contains: trimmed, mode: "insensitive" as const };

  try {
    const rows = await prisma.user.findMany({
      where: {
        deletedAt: null,
        status: { not: "deleted" },
        OR: [
          { firstName: contains },
          { lastName: contains },
          { username: contains },
          { email: contains },
        ],
      },
      take: limit,
      orderBy: { createdAt: "desc" },
      select: { id: true, accountType: true, ...PERSON_SELECT },
    });

    return rows.map((user) => ({
      userId: user.id,
      name: personName(user),
      email: maskEmail(user.email),
      kind: user.accountType ?? "—",
      city: cityOf(user),
    }));
  } catch {
    return [];
  }
}

/** Active staff with a real `User` row, for the team-chat pickers. */
export async function staffOptions(): Promise<PersonOption[]> {
  try {
    const rows = await prisma.staffMember.findMany({
      where: { status: "active" },
      orderBy: [{ level: "asc" }, { createdAt: "asc" }],
      select: {
        level: true,
        user: { select: { id: true, firstName: true, lastName: true, username: true, email: true } },
      },
    });
    return rows.map((row) => ({
      userId: row.user.id,
      name: personName(row.user),
      email: maskEmail(row.user.email),
      kind: row.level,
      city: null,
    }));
  } catch {
    return [];
  }
}

/* -------------------------------------------------------------------------- */
/* Broadcasts                                                                 */
/* -------------------------------------------------------------------------- */

export type BroadcastRow = {
  id: string;
  subject: string | null;
  body: string;
  sentAt: Date;
  staffOnly: boolean;
  recipients: number;
  read: number;
  acknowledged: number;
};

/**
 * `Thread.contextType` tells the two broadcast surfaces apart.
 *
 * A staff announcement and a customer announcement are the same shape and very
 * different blast radii, so they are not one list with a filter somebody can
 * clear by accident.
 */
export const BROADCAST_USERS = "BroadcastUsers";
export const BROADCAST_STAFF = "BroadcastStaff";

/** A direct staff thread's deterministic key: the two user ids, sorted. */
export const TEAM_DIRECT = "TeamDirect";

export function directPairKey(a: string, b: string): string {
  return [a, b].sort().join(":");
}

export type BroadcastList = { rows: BroadcastRow[]; error: string | null };

export async function listBroadcasts(
  contextType: typeof BROADCAST_USERS | typeof BROADCAST_STAFF,
): Promise<BroadcastList> {
  try {
    const rows = await prisma.thread.findMany({
      where: { kind: "broadcast", contextType },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        subject: true,
        createdAt: true,
        messages: { orderBy: { createdAt: "asc" }, take: 1, select: { body: true } },
        // Every participant IS a recipient: `createBroadcast` does not add the
        // sender, who is identified by `Message.senderId`. So the counts here
        // need no role filter — and a staff announcement, whose recipients all
        // hold role "staff", is not silently counted as zero.
        participants: { select: { lastReadAt: true, acknowledgedAt: true } },
      },
    });

    return {
      rows: rows.map((row) => ({
        id: row.id,
        subject: row.subject,
        body: row.messages[0]?.body ?? "",
        sentAt: row.createdAt,
        staffOnly: contextType === BROADCAST_STAFF,
        recipients: row.participants.length,
        read: row.participants.filter((p) => p.lastReadAt).length,
        acknowledged: row.participants.filter((p) => p.acknowledgedAt).length,
      })),
      error: null,
    };
  } catch (error) {
    return { rows: [], error: describeError(error, "Could not load broadcasts.") };
  }
}

export type BroadcastRecipient = {
  userId: string;
  name: string;
  email: string;
  /** Null until they open it. */
  readAt: Date | null;
  acknowledgedAt: Date | null;
  /**
   * The `OutboundMessage.status` of this person's email leg — "sent",
   * "suppressed", "throttled", "bounced", "failed", "dry-run" — or null when
   * no row exists, which means no email was attempted for them at all.
   *
   * It is not the same fact as the participant row existing. The participant
   * row is the IN-APP delivery; the email is a separate dispatch through the
   * volume guard, and it routinely does not happen — the per-dispatch cap, the
   * recipient's own preferences, a suppression, a bounce. The page used to
   * print "Delivered: Yes" for every recipient as a constant, so a 500-person
   * broadcast made 500 claims of delivery including for the addresses that
   * bounced.
   */
  emailStatus: string | null;
  /** The error or guard reason behind `emailStatus`, when there is one. */
  emailDetail: string | null;
};

/**
 * One broadcast's email legs, by lower-cased address.
 *
 * There is no column joining an `OutboundMessage` to a `Thread`: the email leg
 * goes out through `dispatchEvent("broadcast.sent")`, which stamps `ruleId`
 * and nothing else. So the join is the rules that answer `broadcast.sent`,
 * plus the window the dispatch ran in — it is synchronous and immediately
 * after the thread write, so an hour is generous by orders of magnitude.
 *
 * Best effort by construction, and it fails to an honest "unknown" rather than
 * taking the page down: `NotificationRule` is a Phase 7 table like the rest.
 *
 * ponytail: first row wins per address. Two enabled rules both matching
 * `broadcast.sent` would give a recipient two legs and this reports the
 * earlier; add a rule column to the ledger if that ever becomes a real setup.
 */
async function broadcastEmailLegs(
  sentAt: Date,
  addresses: string[],
): Promise<Map<string, { status: string; detail: string | null }>> {
  const legs = new Map<string, { status: string; detail: string | null }>();
  if (addresses.length === 0) return legs;

  try {
    const rules = await prisma.notificationRule.findMany({
      where: { eventType: "broadcast.sent" },
      select: { id: true },
    });
    if (rules.length === 0) return legs;

    const rows = await prisma.outboundMessage.findMany({
      where: {
        channel: "email",
        ruleId: { in: rules.map((rule) => rule.id) },
        toRef: { in: addresses },
        createdAt: { gte: new Date(sentAt.getTime() - 60_000), lt: new Date(sentAt.getTime() + 3_600_000) },
      },
      orderBy: { createdAt: "asc" },
      select: { toRef: true, status: true, error: true },
    });
    for (const row of rows) {
      if (!legs.has(row.toRef)) legs.set(row.toRef, { status: row.status, detail: row.error });
    }
  } catch (caught) {
    // Reporting "unknown" is correct; reporting "Yes" is what this whole
    // change exists to stop.
    console.error("[broadcasts] could not read the email legs:", caught);
  }
  return legs;
}

export type BroadcastDetail = {
  id: string;
  subject: string | null;
  body: string;
  sentAt: Date;
  sentByName: string;
  staffOnly: boolean;
  recipients: BroadcastRecipient[];
};

/**
 * One broadcast, with every recipient's delivery, read and acknowledgement
 * state.
 *
 * Delivery is the `ThreadParticipant` row existing, read is `lastReadAt`, and
 * acknowledgement is `acknowledgedAt`. Three distinct facts, which is why the
 * list shows all three rather than collapsing "read" and "got it" — the plan's
 * "done when" names the acknowledgement list being accurate, and a list that
 * calls an open a confirmation is not.
 */
export async function loadBroadcast(
  id: string,
): Promise<{ detail: BroadcastDetail | null; error: string | null }> {
  try {
    const row = await prisma.thread.findFirst({
      where: { id, kind: "broadcast" },
      select: {
        id: true,
        subject: true,
        contextType: true,
        createdAt: true,
        messages: {
          orderBy: { createdAt: "asc" },
          take: 1,
          select: {
            body: true,
            sender: { select: { firstName: true, lastName: true, username: true } },
          },
        },
        participants: {
          orderBy: { joinedAt: "asc" },
          select: {
            userId: true,
            lastReadAt: true,
            acknowledgedAt: true,
            user: { select: { firstName: true, lastName: true, username: true, email: true } },
          },
        },
      },
    });
    if (!row) return { detail: null, error: null };

    const first = row.messages[0];
    const legs = await broadcastEmailLegs(
      row.createdAt,
      row.participants.map((p) => p.user.email.trim().toLowerCase()),
    );
    return {
      detail: {
        id: row.id,
        subject: row.subject,
        body: first?.body ?? "",
        sentAt: row.createdAt,
        sentByName: first ? personName(first.sender) : "—",
        staffOnly: row.contextType === BROADCAST_STAFF,
        recipients: row.participants.map((p) => {
          const leg = legs.get(p.user.email.trim().toLowerCase());
          return {
            userId: p.userId,
            name: personName(p.user),
            email: p.user.email,
            readAt: p.lastReadAt,
            acknowledgedAt: p.acknowledgedAt,
            emailStatus: leg?.status ?? null,
            emailDetail: leg?.detail ?? null,
          };
        }),
      },
      error: null,
    };
  } catch (error) {
    return { detail: null, error: describeError(error, "Could not load that broadcast.") };
  }
}

/* -------------------------------------------------------------------------- */
/* Team chat                                                                  */
/* -------------------------------------------------------------------------- */

export type TeamThreadRow = {
  id: string;
  subject: string | null;
  direct: boolean;
  lastMessageAt: Date | null;
  createdAt: Date;
  messageCount: number;
  others: string[];
  unread: boolean;
};

export type TeamChatData = {
  threads: TeamThreadRow[];
  /** Staff announcements, newest first, with this viewer's own ack state. */
  announcements: Array<BroadcastRow & { acknowledgedByMe: boolean; mine: boolean }>;
  staff: PersonOption[];
  error: string | null;
};

/**
 * The team-chat surface for the signed-in staff member.
 *
 * Scoped to threads they are a participant of, with no parameter that could
 * name somebody else's — the same boundary `_lib/notifications.ts` draws for
 * the inbox. A `convos.view` holder can read any thread through
 * `/admin/conversations`, where the read is logged; team chat is your own
 * messages and is not a back door around that log.
 */
export async function loadTeamChat(): Promise<TeamChatData> {
  const me = await adminViewer();
  if (!me) return { threads: [], announcements: [], staff: [], error: null };

  if (isPlaceholderUserId(me.userId)) {
    return {
      threads: [],
      announcements: [],
      staff: await staffOptions(),
      error:
        "That sign-in has no user record yet, so it cannot be a party to a team thread. " +
        "Add a staff record for it on /admin/people.",
    };
  }

  try {
    const [threads, announcements, staff] = await Promise.all([
      prisma.thread.findMany({
        where: {
          kind: "team",
          participants: { some: { userId: me.userId, leftAt: null } },
        },
        orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
        take: 100,
        select: {
          id: true,
          subject: true,
          contextType: true,
          lastMessageAt: true,
          createdAt: true,
          _count: { select: { messages: true } },
          participants: {
            where: { leftAt: null },
            select: {
              userId: true,
              lastReadAt: true,
              user: { select: { firstName: true, lastName: true, username: true } },
            },
          },
        },
      }),
      prisma.thread.findMany({
        where: { kind: "broadcast", contextType: BROADCAST_STAFF },
        orderBy: { createdAt: "desc" },
        take: 25,
        select: {
          id: true,
          subject: true,
          createdAt: true,
          messages: {
            orderBy: { createdAt: "asc" },
            take: 1,
            select: { body: true, senderId: true },
          },
          participants: {
            select: { userId: true, lastReadAt: true, acknowledgedAt: true },
          },
        },
      }),
      staffOptions(),
    ]);

    return {
      threads: threads.map((row) => {
        const mine = row.participants.find((p) => p.userId === me.userId);
        return {
          id: row.id,
          subject: row.subject,
          direct: row.contextType === TEAM_DIRECT,
          lastMessageAt: row.lastMessageAt,
          createdAt: row.createdAt,
          messageCount: row._count.messages,
          others: row.participants
            .filter((p) => p.userId !== me.userId)
            .map((p) => personName(p.user)),
          unread: Boolean(
            row.lastMessageAt && (!mine?.lastReadAt || mine.lastReadAt < row.lastMessageAt),
          ),
        };
      }),
      announcements: announcements.map((row) => {
        const recipients = row.participants;
        const mine = recipients.find((p) => p.userId === me.userId);
        return {
          id: row.id,
          subject: row.subject,
          body: row.messages[0]?.body ?? "",
          sentAt: row.createdAt,
          staffOnly: true,
          recipients: recipients.length,
          read: recipients.filter((p) => p.lastReadAt).length,
          acknowledged: recipients.filter((p) => p.acknowledgedAt).length,
          acknowledgedByMe: Boolean(mine?.acknowledgedAt),
          mine: row.messages[0]?.senderId === me.userId,
        };
      }),
      staff,
      error: null,
    };
  } catch (error) {
    return {
      threads: [],
      announcements: [],
      staff: [],
      error: describeError(error, "Could not load team chat."),
    };
  }
}

/* -------------------------------------------------------------------------- */
/* The email leg                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The email fan-out is NOT here.
 *
 * `thread-actions.ts` hands the send to `dispatchEvent`, which reads the §5.3
 * notification matrix so each recipient gets the channels their own
 * preference asks for. Two consequences worth knowing from this side:
 *
 *   1. The per-send recipient ceiling is `DISPATCH_RECIPIENT_CAP` from
 *      `@/lib/notifications/event`. The broadcasts page imports it straight
 *      from there to show the cap before anybody presses send — not
 *      re-exported through this module, which is imported by a page whose
 *      module graph has no business pulling in the mail transport.
 *   2. The in-app leg has no cap: a `Thread`, its `ThreadParticipant` rows and
 *      one `Message` are three inserts whatever the audience size.
 */
