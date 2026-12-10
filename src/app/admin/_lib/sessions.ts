import "server-only";

import { prisma } from "@/lib/db";
import { type Money, multiply, round, toMoney, zero } from "@/lib/money/decimal";
import {
  type Conflict,
  type SessionWindow,
  endOf,
  findConflicts,
  holdsItsSlot,
  slotCovers,
} from "@/lib/sessions/conflicts";
import { DEFAULT_TIMEZONE, inZone, safeZone } from "@/lib/sessions/timezone";

import { can, isMissingTableError } from "./access";
import { noteWithoutMoney } from "./money-fields";
import { getSurface } from "./surfaces";
import {
  FILTER_PARAM,
  type FilterClause,
  parseFilters,
  serialiseFilters,
  toPrismaWhere,
  validateFilters,
} from "../_ui/ledger-filters";
import {
  type AttendanceMark,
  type PersonPick,
  type SessionFilters,
  type SessionRow,
  type SlotRow,
  isSessionStatus,
} from "./sessions-shared";
import {
  DEFAULT_PAGE_SIZE,
  clampPage,
  finishPage,
  parseMultiSort,
  parsePage,
  planPage,
  toPrismaOrderBy,
  type KeysetOrder,
  type MultiSortState,
  type PageState,
  type QueryInput,
  type SortDirection,
} from "../_ui/ledger-state";

/**
 * Reading teaching operations, for the four Phase 8 surfaces.
 *
 * Every loader returns `{ …, error }` and NEVER throws. That is not
 * politeness: `TeachingSession`, `Attendance` and `LessonNote` ship before
 * their migration runs, so on this environment the tables genuinely do not
 * exist. A loader that lets `P2021` escape takes down every admin page that
 * imports it, which has happened in this project once already.
 * `isMissingTableError` matches on the Prisma CODE and the SQLSTATE, never on
 * message text — a message is a locale and a driver version away from
 * changing, and matching it is how a swallowed error becomes a swallowed
 * outage.
 *
 * Filters are GET params, like `/admin/leads`: a filtered calendar is a URL
 * you can paste into a handover note, and it works without client JavaScript.
 *
 * ## Times
 *
 * `scheduledAt` is UTC in the column and nothing else. Every rendering goes
 * through `inZone` from `@/lib/sessions/timezone`, and every row carries TWO
 * renderings — the tutor's and the student's — because this business teaches
 * Gulf students from Indian tutors and "4pm" is two different instants
 * depending on who said it. Nothing here formats a time by hand, and no
 * offset is written down anywhere.
 */

export {
  CANCELLATION_REASONS,
  CANCELLATION_REASON_LABELS,
  QUOTE_TTL_MINUTES,
  SESSION_MODES,
  SESSION_STATUSES,
  SESSION_STATUS_LABELS,
  WEEKDAY_LABELS,
  hasActiveSessionFilter,
  isSessionMode,
  isSessionStatus,
  type AttendanceMark,
  type PackagePlan,
  type PersonPick,
  type QuotedCancellation,
  type SessionActionResult,
  type SessionFilters,
  type SessionMode,
  type SessionRow,
  type SessionStatus,
  type SlotRow,
} from "./sessions-shared";

export const MIGRATION_PENDING =
  "Teaching operations are not available on this environment yet — the Phase 8 migration (database/migrations/phase8/001-teaching-operations.sql) has not been run.";

/**
 * The attendance QUEUE's cap. Not the ledger's — that one pages.
 *
 * A queue is allowed to be capped: it is "the next however many things to look
 * at", and the attendance screen narrows to sessions that have already happened
 * and are not resolved. The ledger is a different promise — every class, in
 * order, findable — so it reads `?page` and `?per` instead and the count beside
 * the pager is a real `count()`.
 */
export const SESSION_LIMIT = 200;

/**
 * Columns a URL may order the ledger by.
 *
 * An allow-list, exactly as `QUALITY_SORT_KEYS` is: a key from here reaches
 * `orderBy: { [key]: direction }`, so without the list a URL could order by any
 * column on the model — `meetLink`, or a relation's. Every entry is a real
 * scalar column of `TeachingSession`; a key that is not spelled like one is a
 * P2009 at query time, which on this surface means a 500 on an operator's
 * ledger rather than a 404.
 *
 * Deliberately NOT here:
 *
 *   - `id`, because `sessionOrderBy` appends it as the tiebreaker and a URL
 *     naming it too would produce `[{ id: "desc" }, { id: "asc" }]`.
 *   - the student's local time, which is the same instant as the tutor's —
 *     `scheduledAt` — rendered through a second zone. Two columns ordering by
 *     one column would just be two names for the same sort.
 *   - `cancellationFee`, which is nullable: a descending sort would put every
 *     unfeed class first, and `nulls: "last"` is not expressible through the
 *     shared `toPrismaOrderBy`.
 */
export const SESSION_SORT_KEYS = ["scheduledAt", "subject", "status", "durationMinutes"] as const;

/**
 * The ledger's `orderBy`, always ending in a unique column.
 *
 * `id` last is what makes paging safe. `skip`/`take` is a window on an ORDERED
 * list, and a sort on `status` alone leaves hundreds of rows tied — Postgres is
 * then free to return a tied row in a different position on each query, so the
 * same class appears on page 2 and page 3 while another is never shown at all.
 * A unique final key makes the order total, which makes the pages disjoint.
 */
export function sessionOrderBy(sort: MultiSortState): Array<Record<string, SortDirection>> {
  // Newest class first with nothing chosen: the ledger opens on what just
  // happened, which is what an operator is usually looking for.
  if (sort.length === 0) return [{ scheduledAt: "desc" }, { id: "asc" }];
  return [...toPrismaOrderBy(sort), { id: "asc" }];
}

/** `sessionOrderBy([])` as a keyset order, for cursor paging past KEYSET_THRESHOLD rows. */
export const SESSION_KEYSET: KeysetOrder = { field: "scheduledAt", direction: "desc", idDirection: "asc" };

/**
 * Prisma's "column does not exist" (P2022) and the raw Postgres 42703 it wraps.
 *
 * ## Why a second predicate
 *
 * `isMissingTableError` is not enough here, and the reason is specific to this
 * phase: the same migration that creates `TeachingSession` also adds two
 * COLUMNS to a table that already exists —
 * `TutorAvailability.effectiveFrom` and `.effectiveTo`. So on an unmigrated
 * environment `/admin/timetable` does not get P2021 from a missing table, it
 * gets P2022 from a missing column, and the operator would have been shown raw
 * driver text instead of "the migration has not run".
 *
 * Matched by CODE and SQLSTATE only, never by message text — a message is a
 * driver version and a locale away from changing, and a predicate that reads
 * one is a swallowed outage waiting to happen. Kept local rather than widened
 * into `isMissingTableError`, because that one predicate decides whether a
 * database error may downgrade the access model across the whole console, and
 * "a column is missing" is a different claim from "a table is missing".
 */
export function isMissingColumnError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P2022" || code === "42703") return true;
  const cause = (error as { cause?: unknown }).cause;
  return Boolean(cause && cause !== error && isMissingColumnError(cause));
}

function describeError(error: unknown, fallback: string): string {
  if (isMissingTableError(error) || isMissingColumnError(error)) return MIGRATION_PENDING;
  return error instanceof Error ? error.message : fallback;
}

/** A GET param that may legitimately arrive repeated. */
function one(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0]?.trim() ?? "";
  return value?.trim() ?? "";
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function parseSessionFilters(
  query: Record<string, string | string[] | undefined>,
): SessionFilters {
  const status = one(query.status);
  const from = one(query.from);
  const to = one(query.to);
  return {
    tutorId: one(query.tutor),
    studentId: one(query.student),
    status: isSessionStatus(status) ? status : null,
    from: DATE_ONLY.test(from) ? from : "",
    to: DATE_ONLY.test(to) ? to : "",
  };
}

/**
 * The instant a `YYYY-MM-DD` filter boundary means.
 *
 * Read as a UTC day, deliberately and visibly: a date range typed by an
 * operator in Delhi and the same range typed in Dubai must select the same
 * rows, or two people reading the same URL get different totals. The filter is
 * about which stored instants to fetch, not about anybody's local day — the
 * per-person rendering happens on the row.
 */
function dayBoundary(date: string, endOfDay: boolean): Date {
  return new Date(`${date}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`);
}

/**
 * The filter bar's state as saved-view clauses, so "save this view" keeps what
 * the bar was showing. The day bounds are the same UTC boundaries as below.
 */
export function sessionFilterClauses(filters: SessionFilters): FilterClause[] {
  return [
    ...(filters.status ? [{ key: "status", op: "is" as const, value: filters.status }] : []),
    ...(filters.tutorId ? [{ key: "tutorId", op: "is" as const, value: filters.tutorId }] : []),
    ...(filters.studentId ? [{ key: "studentId", op: "is" as const, value: filters.studentId }] : []),
    ...(filters.from ? [{ key: "scheduledAt", op: "gte" as const, value: dayBoundary(filters.from, false).toISOString() }] : []),
    ...(filters.to ? [{ key: "scheduledAt", op: "lte" as const, value: dayBoundary(filters.to, true).toISOString() }] : []),
  ];
}

function whereFrom(filters: SessionFilters) {
  const range: { gte?: Date; lte?: Date } = {};
  if (filters.from) range.gte = dayBoundary(filters.from, false);
  if (filters.to) range.lte = dayBoundary(filters.to, true);

  return {
    ...(filters.tutorId ? { tutorId: filters.tutorId } : {}),
    ...(filters.studentId ? { studentId: filters.studentId } : {}),
    ...(filters.status ? { status: filters.status } : {}),
    ...(range.gte || range.lte ? { scheduledAt: range } : {}),
  };
}

/* -------------------------------------------------------------------------- */
/* Zones                                                                      */
/* -------------------------------------------------------------------------- */

export type ZoneBook = {
  tutor: Map<string, string>;
  student: Map<string, string>;
};

/**
 * Which zone each person is in.
 *
 * Neither `User` nor `Tutor` has a `timezone` column, so it is derived from
 * the two places the information actually exists:
 *
 *   - a tutor's own `TutorAvailability.timezone`, which is the zone they
 *     declared their teaching hours in;
 *   - a student's `StudentProfile.city` matched against `City.timezone`.
 *
 * Both fall back to `DEFAULT_TIMEZONE` through `safeZone`, and the fallback is
 * visible on screen as the zone name beside the time — so an operator can see
 * that a Dubai family is being shown IST and fix the profile, rather than
 * reading a wrong time that looks right.
 *
 * ponytail: derived per page load from two small queries. A `timezone` column
 * on `User` would make this one join and is the right fix when somebody is
 * next in the schema.
 */
export async function zonesFor(tutorIds: string[], studentIds: string[]): Promise<ZoneBook> {
  const book: ZoneBook = { tutor: new Map(), student: new Map() };

  if (tutorIds.length > 0) {
    try {
      const slots = await prisma.tutorAvailability.findMany({
        where: { tutorId: { in: tutorIds }, isActive: true },
        orderBy: [{ createdAt: "asc" }],
        select: { tutorId: true, timezone: true },
      });
      for (const slot of slots) {
        if (!book.tutor.has(slot.tutorId)) book.tutor.set(slot.tutorId, safeZone(slot.timezone));
      }
    } catch {
      // No availability rows, or an unreachable table: everybody defaults.
    }
  }

  if (studentIds.length > 0) {
    try {
      const profiles = await prisma.studentProfile.findMany({
        where: { userId: { in: studentIds } },
        select: { userId: true, city: true },
      });
      const cityNames = [...new Set(profiles.map((p) => p.city.trim()).filter(Boolean))];
      /**
       * An OR of case-insensitive `equals`, not `in` with a mode.
       *
       * `StringFilter` accepts `mode` beside `in` so the shorter form
       * typechecks, but whether it actually folds case for a list is a
       * provider detail — and the failure would be silent: a Dubai family
       * quietly rendered in IST. `equals` with `mode` is the form already
       * proven in this codebase, and the list here is one entry per distinct
       * city on the page.
       */
      const cities =
        cityNames.length > 0
          ? await prisma.city.findMany({
              where: { OR: cityNames.map((name) => ({ name: { equals: name, mode: "insensitive" as const } })) },
              select: { name: true, timezone: true },
            })
          : [];
      const byCity = new Map(cities.map((city) => [city.name.toLowerCase(), city.timezone]));
      for (const profile of profiles) {
        book.student.set(profile.userId, safeZone(byCity.get(profile.city.trim().toLowerCase())));
      }
    } catch {
      // Same: default rather than fail the page.
    }
  }

  return book;
}

export function tutorZoneOf(book: ZoneBook, tutorId: string): string {
  return book.tutor.get(tutorId) ?? DEFAULT_TIMEZONE;
}

export function studentZoneOf(book: ZoneBook, studentId: string | null): string {
  return (studentId ? book.student.get(studentId) : null) ?? DEFAULT_TIMEZONE;
}

/* -------------------------------------------------------------------------- */
/* What a session is worth                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The value a cancellation fee is a percentage OF.
 *
 * One function, so the quote, the charge and the ledger cannot disagree. A
 * package's `ratePerSession` is the authoritative figure when there is a
 * package; otherwise the tutor's hourly rate scaled by the lesson's length,
 * computed in `Decimal` because `0.1 + 0.2` is not `0.3` in IEEE-754 and a fee
 * that drifts from what was charged is a dispute.
 */
export function sessionValueOf(input: {
  packageRate: unknown;
  tutorHourlyRate: unknown;
  durationMinutes: number;
}): Money {
  if (input.packageRate !== null && input.packageRate !== undefined) {
    return round(toMoney(input.packageRate));
  }
  if (input.tutorHourlyRate === null || input.tutorHourlyRate === undefined) return zero();
  const minutes = Number.isFinite(input.durationMinutes) ? Math.max(0, input.durationMinutes) : 0;
  return round(multiply(toMoney(input.tutorHourlyRate), minutes).dividedBy(60));
}

/* -------------------------------------------------------------------------- */
/* Row assembly                                                               */
/* -------------------------------------------------------------------------- */

const SESSION_SELECT = {
  id: true,
  subject: true,
  status: true,
  mode: true,
  scheduledAt: true,
  durationMinutes: true,
  tutorId: true,
  studentId: true,
  packageId: true,
  meetLink: true,
  startedAt: true,
  endedAt: true,
  cancellationNote: true,
  rescheduledFromId: true,
  tutor: { select: { id: true, displayName: true, currency: true } },
  student: { select: { id: true, firstName: true, lastName: true, username: true } },
  package: { select: { id: true, currency: true } },
  attendance: {
    select: {
      userId: true,
      role: true,
      status: true,
      markedById: true,
      markedAt: true,
      note: true,
      user: { select: { firstName: true, lastName: true, username: true } },
    },
  },
  lessonNotes: { select: { id: true } },
} as const;

/**
 * The fee column, read only for a viewer holding `money.rates`: a cancellation
 * fee is finance. Spread into every session read, so without it the fee never
 * leaves the database and the row carries `cancellationFee: null`. Fails
 * closed, because these loaders never throw.
 */
async function feeSelect(): Promise<{ cancellationFee: boolean }> {
  return { cancellationFee: await can("money.rates").catch(() => false) };
}

type RawSession = {
  id: string;
  subject: string;
  status: string;
  mode: string;
  scheduledAt: Date;
  durationMinutes: number;
  tutorId: string;
  studentId: string | null;
  packageId: string | null;
  meetLink: string | null;
  startedAt: Date | null;
  endedAt: Date | null;
  cancellationFee: unknown;
  cancellationNote: string | null;
  rescheduledFromId: string | null;
  tutor: { id: string; displayName: string; currency: string } | null;
  student: { id: string; firstName: string | null; lastName: string | null; username: string } | null;
  package: { id: string; currency: string } | null;
  attendance: Array<{
    userId: string;
    role: string;
    status: string;
    markedById: string | null;
    markedAt: Date;
    note: string | null;
    user: { firstName: string | null; lastName: string | null; username: string } | null;
  }>;
  lessonNotes: Array<{ id: string }>;
};

function personName(
  person: { firstName: string | null; lastName: string | null; username: string } | null,
): string {
  if (!person) return "—";
  const full = [person.firstName, person.lastName].filter(Boolean).join(" ").trim();
  return full || person.username;
}

type SessionExtras = Map<string, { cancelledBy: string | null; lateStartMinutes: number | null }>;

/**
 * The phase14 columns, read on their own so a database that has not had the
 * migration yet loses only these two fields (P2022), never the whole ledger.
 */
export async function sessionExtras(ids: string[]): Promise<SessionExtras> {
  if (ids.length === 0) return new Map();
  try {
    const rows = await prisma.teachingSession.findMany({
      where: { id: { in: ids } },
      select: { id: true, cancelledBy: true, lateStartMinutes: true },
    });
    return new Map(rows.map((row) => [row.id, { cancelledBy: row.cancelledBy, lateStartMinutes: row.lateStartMinutes }]));
  } catch (error) {
    if (isMissingColumnError(error)) return new Map();
    throw error;
  }
}

function toRow(raw: RawSession, book: ZoneBook, extras: SessionExtras = new Map()): SessionRow {
  const tutorZone = tutorZoneOf(book, raw.tutorId);
  const studentZone = studentZoneOf(book, raw.studentId);

  return {
    id: raw.id,
    subject: raw.subject,
    status: raw.status,
    mode: raw.mode,
    scheduledAt: raw.scheduledAt,
    durationMinutes: raw.durationMinutes,

    tutorId: raw.tutorId,
    tutorName: raw.tutor?.displayName ?? "—",
    tutorZone,
    tutorLocal: inZone(raw.scheduledAt, tutorZone),

    studentId: raw.studentId,
    studentName: personName(raw.student),
    studentZone,
    studentLocal: inZone(raw.scheduledAt, studentZone),

    packageId: raw.packageId,
    meetLink: raw.meetLink,

    // Rounded explicitly before it is formatted, which is the house rule for
    // every amount that leaves a money module — `toFixed` alone would lean on
    // whatever rounding mode the Decimal happens to be configured with.
    cancellationFee:
      raw.cancellationFee === null || raw.cancellationFee === undefined
        ? null
        : round(toMoney(raw.cancellationFee)).toFixed(2),
    // No fee key on the row means feeSelect() left it out: no money.rates.
    cancellationNote: raw.cancellationFee === undefined ? noteWithoutMoney(raw.cancellationNote) : raw.cancellationNote,
    cancelledBy: extras.get(raw.id)?.cancelledBy ?? null,
    lateStartMinutes: extras.get(raw.id)?.lateStartMinutes ?? null,
    currency: raw.package?.currency ?? raw.tutor?.currency ?? "INR",
    rescheduledFromId: raw.rescheduledFromId,

    startedAt: raw.startedAt,
    endedAt: raw.endedAt,

    marks: raw.attendance.map(
      (mark): AttendanceMark => ({
        userId: mark.userId,
        role: mark.role,
        status: mark.status,
        markedById: mark.markedById,
        markedAt: mark.markedAt,
        note: mark.note,
        personName: personName(mark.user),
      }),
    ),
    hasLessonNote: raw.lessonNotes.length > 0,
  };
}

async function rowsFrom(raw: RawSession[]): Promise<SessionRow[]> {
  const book = await zonesFor(
    [...new Set(raw.map((row) => row.tutorId))],
    [...new Set(raw.map((row) => row.studentId).filter((id): id is string => Boolean(id)))],
  );
  const extras = await sessionExtras(raw.map((row) => row.id));
  return raw.map((row) => toRow(row, book, extras));
}

/* -------------------------------------------------------------------------- */
/* The calendar and ledger                                                    */
/* -------------------------------------------------------------------------- */

export type SessionList = {
  rows: SessionRow[];
  /** `?f=` clauses (a saved view's filters), validated against the sessions surface. */
  clauses: FilterClause[];
  /** The bar and the clauses together, serialised: what "save this view" stores. */
  viewFilters: string | null;
  /** Every row the filter matches, not the number on screen. */
  total: number;
  /** The order the rows came back in, for the sortable headers. */
  sort: MultiSortState;
  /** Clamped to the pages that exist, so the pager cannot offer page 40 of 9. */
  page: PageState;
  byStatus: Record<string, number>;
  /** Sessions happening right now, for the live wall. */
  liveNow: SessionRow[];
  /**
   * True when more classes are running than the wall shows.
   *
   * The wall is capped and stays capped — see `LIVE_WALL_LIMIT` — so the one
   * thing that must not happen is it reading as complete. That is the same
   * failure the ledger's old 200-row truncation was, one widget smaller.
   */
  liveTruncated: boolean;
  error: string | null;
};

/**
 * How many running classes the live wall lists.
 *
 * A cap, deliberately, unlike the ledger below it: this is a glance at what is
 * on air, not a record, and an unbounded read here would grow with the business
 * on a query that runs on every page load.
 *
 * Which is exactly why it is probed with `take: LIMIT + 1`. That is a "there is
 * more" probe and nothing better — it cannot say HOW many more, so the wall
 * never claims a count it has not got. It only stops a capped list from
 * presenting itself as all of them.
 */
export const LIVE_WALL_LIMIT = 50;

/**
 * One page of the ledger.
 *
 * `query` is the whole search string, not just the filters: `?sort=`, `?page=`
 * and `?per=` are read here through the same helpers every other ledger uses,
 * so a sorted, filtered, paged view stays one shareable URL.
 *
 * `total` is a real `count(*)` over the same `where` as the rows — not a
 * `take: n + 1` "there is more" probe — which is what lets the pager say "page
 * 4 of 9" and mean it.
 */
export async function listSessions(
  filters: SessionFilters,
  query: QueryInput = {},
  now: Date = new Date(),
): Promise<SessionList> {
  const sort = parseMultiSort(query, SESSION_SORT_KEYS);
  const page = parsePage(query, DEFAULT_PAGE_SIZE);
  const fields = getSurface("sessions")?.filterFields ?? [];
  const clauses = validateFilters(
    parseFilters(query instanceof URLSearchParams ? query.get(FILTER_PARAM) : query[FILTER_PARAM]),
    fields,
  );
  const viewFilters = serialiseFilters([...sessionFilterClauses(filters), ...clauses]);
  const empty: SessionList = {
    rows: [],
    clauses,
    viewFilters,
    total: 0,
    sort,
    page,
    byStatus: {},
    liveNow: [],
    liveTruncated: false,
    error: null,
  };

  try {
    const fee = await feeSelect();
    const where = clauses.length > 0 ? { AND: [whereFrom(filters), toPrismaWhere(clauses, fields)] } : whereFrom(filters);

    // Counted BEFORE the rows are fetched, so the page can be clamped before
    // the offset is computed from it: `?page=900` on a nine-page ledger must
    // show page 9, not an empty table captioned "No classes match this filter".
    const total = await prisma.teachingSession.count({ where });
    // Past KEYSET_THRESHOLD rows the default order pages by cursor, never OFFSET.
    const plan = planPage(query, clampPage(page, total), sort.length > 0 ? null : SESSION_KEYSET);

    const [found, grouped] = await Promise.all([
      prisma.teachingSession.findMany({
        where: plan.where ? { AND: [where, plan.where] } : where,
        orderBy: plan.orderBy ?? sessionOrderBy(sort),
        skip: plan.skip,
        take: plan.take,
        select: { ...SESSION_SELECT, ...fee },
      }),
      prisma.teachingSession.groupBy({ by: ["status"], _count: { _all: true } }),
    ]);
    const { rows: raw, page: paged } = finishPage(plan, found, total, (row) => row.scheduledAt);

    /**
     * What is running right now.
     *
     * A session's end is `scheduledAt + durationMinutes`, which is not a
     * column, so the window is narrowed in SQL to anything that started in the
     * last six hours and then filtered by `endOf` — the same function the
     * conflict detector uses, so "running" and "occupied" cannot drift apart.
     */
    const started = await prisma.teachingSession.findMany({
      where: {
        status: "scheduled",
        scheduledAt: { lte: now, gte: new Date(now.getTime() - 6 * 3_600_000) },
      },
      orderBy: [{ scheduledAt: "asc" }],
      // One past the wall: see LIVE_WALL_LIMIT. The extra row is never rendered
      // and is only ever asked "did you exist".
      take: LIVE_WALL_LIMIT + 1,
      select: { ...SESSION_SELECT, ...fee },
    });

    const [rows, liveRows] = await Promise.all([
      rowsFrom(raw as unknown as RawSession[]),
      rowsFrom(started.slice(0, LIVE_WALL_LIMIT) as unknown as RawSession[]),
    ]);

    return {
      rows,
      clauses,
      viewFilters,
      total,
      sort,
      page: paged,
      byStatus: Object.fromEntries(grouped.map((g) => [g.status, g._count._all])),
      liveNow: liveRows.filter((row) => endOf(row).getTime() > now.getTime()),
      liveTruncated: started.length > LIVE_WALL_LIMIT,
      error: null,
    };
  } catch (error) {
    return { ...empty, error: describeError(error, "Could not load sessions.") };
  }
}

export type SessionDetail = {
  row: SessionRow;
  /** The session this one replaced, and the ones that replaced it. */
  movedFrom: SessionRow | null;
  movedTo: SessionRow[];
  note: {
    topicsCovered: string;
    homework: string | null;
    studentRating: number | null;
    privateNote: string | null;
    sharedWithParent: boolean;
    createdAt: Date;
  } | null;
  cancelledAt: Date | null;
};

export async function loadSession(id: string): Promise<{ detail: SessionDetail | null; error: string | null }> {
  try {
    const fee = await feeSelect();
    const raw = await prisma.teachingSession.findUnique({
      where: { id },
      select: {
        ...SESSION_SELECT,
        ...fee,
        cancelledAt: true,
        rescheduledFrom: { select: { ...SESSION_SELECT, ...fee } },
        rescheduledTo: { select: { ...SESSION_SELECT, ...fee } },
        lessonNotes: {
          select: {
            id: true,
            topicsCovered: true,
            homework: true,
            studentRating: true,
            privateNote: true,
            sharedWithParent: true,
            createdAt: true,
          },
          orderBy: { createdAt: "desc" },
        },
      },
    });
    if (!raw) return { detail: null, error: null };

    const related = [raw as unknown as RawSession];
    if (raw.rescheduledFrom) related.push(raw.rescheduledFrom as unknown as RawSession);
    for (const next of raw.rescheduledTo ?? []) related.push(next as unknown as RawSession);

    const rows = await rowsFrom(related);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const row = byId.get(raw.id)!;
    const note = raw.lessonNotes[0] ?? null;

    return {
      detail: {
        row,
        movedFrom: raw.rescheduledFrom ? byId.get(raw.rescheduledFrom.id) ?? null : null,
        movedTo: (raw.rescheduledTo ?? [])
          .map((next) => byId.get(next.id))
          .filter((found): found is SessionRow => Boolean(found)),
        note: note
          ? {
              topicsCovered: note.topicsCovered,
              homework: note.homework,
              studentRating: note.studentRating,
              privateNote: note.privateNote,
              sharedWithParent: note.sharedWithParent,
              createdAt: note.createdAt,
            }
          : null,
        cancelledAt: raw.cancelledAt ?? null,
      },
      error: null,
    };
  } catch (error) {
    return { detail: null, error: describeError(error, "Could not open this session.") };
  }
}

/* -------------------------------------------------------------------------- */
/* The attendance queue                                                       */
/* -------------------------------------------------------------------------- */

export type AttendanceQueue = {
  rows: SessionRow[];
  /** Taught sessions nobody has marked yet. */
  unmarked: number;
  error: string | null;
};

/**
 * Sessions whose attendance is worth a human looking at.
 *
 * Anything already in the past and not yet resolved, plus anything a tutor
 * marked that operations may still correct. Deliberately NOT "everything":
 * the marking screen is a queue, and a queue that includes next month's
 * classes is a list.
 */
export async function listAttendanceQueue(
  filters: SessionFilters,
  now: Date = new Date(),
): Promise<AttendanceQueue> {
  try {
    const fee = await feeSelect();
    const base = whereFrom(filters);
    /**
     * The filter's own upper bound, narrowed to "already happened".
     *
     * `Math.min` on the two rather than overwriting: a range ending last week
     * must stay ending last week, or a filtered queue silently shows rows the
     * filter excluded.
     */
    const upper = base.scheduledAt?.lte
      ? new Date(Math.min(base.scheduledAt.lte.getTime(), now.getTime()))
      : now;

    const raw = await prisma.teachingSession.findMany({
      where: {
        ...base,
        // Terminal states need no mark: a moved class is marked on the row that
        // replaced it, and a cancelled one never happened.
        ...(filters.status ? {} : { status: { in: ["scheduled", "completed", "no_show"] } }),
        scheduledAt: { ...(base.scheduledAt ?? {}), lte: upper },
      },
      orderBy: [{ scheduledAt: "desc" }, { id: "asc" }],
      take: SESSION_LIMIT,
      select: { ...SESSION_SELECT, ...fee },
    });

    const rows = await rowsFrom(raw as unknown as RawSession[]);
    return {
      rows,
      unmarked: rows.filter((row) => row.marks.length === 0).length,
      error: null,
    };
  } catch (error) {
    return { rows: [], unmarked: 0, error: describeError(error, "Could not load the attendance queue.") };
  }
}

/* -------------------------------------------------------------------------- */
/* The timetable                                                              */
/* -------------------------------------------------------------------------- */

export type TimetableSlot = SlotRow & {
  /** Sessions in the shown week that this slot covers. */
  covers: string[];
};

export type TimetableView = {
  tutorId: string;
  tutorName: string;
  /** The zone the slots are declared in — Wednesday means Wednesday HERE. */
  zone: string;
  slots: TimetableSlot[];
  sessions: SessionRow[];
  /** Scheduled sessions no active slot covers. */
  uncovered: SessionRow[];
  /** Double bookings among the week's sessions. */
  conflicts: Array<{ sessionId: string; conflict: Conflict }>;
  weekStart: Date;
  weekEnd: Date;
  error: string | null;
};

/**
 * The Monday 00:00 of the week containing `on`, in the SLOT'S zone.
 *
 * In the slot's zone and not UTC, because a Delhi tutor's Wednesday is not the
 * same set of instants as Wednesday in UTC — a 23:00 IST class on Wednesday is
 * already Thursday 17:30 UTC. Computing the grid in UTC silently shifts every
 * late-evening class into the wrong column.
 */
export function weekStartIn(on: Date, zone: string): Date {
  const local = inZone(on, zone);
  const [y, m, d] = local.date.split("-").map(Number);
  const asUtc = Date.UTC(y!, m! - 1, d!);
  const weekday = new Date(asUtc).getUTCDay();
  // Monday-first grid: Sunday (0) belongs to the week that started six days ago.
  const back = weekday === 0 ? 6 : weekday - 1;
  return new Date(asUtc - back * 86_400_000);
}

export async function loadTimetable(
  tutorId: string,
  weekOf: Date = new Date(),
): Promise<TimetableView> {
  const blank: TimetableView = {
    tutorId,
    tutorName: "—",
    zone: DEFAULT_TIMEZONE,
    slots: [],
    sessions: [],
    uncovered: [],
    conflicts: [],
    weekStart: weekOf,
    weekEnd: weekOf,
    error: null,
  };

  if (!tutorId) return blank;

  let tutorName = "—";
  let slots: SlotRow[] = [];
  let zone = DEFAULT_TIMEZONE;

  try {
    const [tutor, availability] = await Promise.all([
      prisma.tutor.findUnique({ where: { id: tutorId }, select: { displayName: true } }),
      prisma.tutorAvailability.findMany({
        where: { tutorId },
        orderBy: [{ dayOfWeek: "asc" }, { startTime: "asc" }],
        select: {
          id: true,
          tutorId: true,
          dayOfWeek: true,
          startTime: true,
          endTime: true,
          timezone: true,
          mode: true,
          isActive: true,
          effectiveFrom: true,
          effectiveTo: true,
        },
      }),
    ]);
    if (!tutor) return { ...blank, error: "That tutor no longer exists." };
    tutorName = tutor.displayName;
    slots = availability.map((slot) => ({ ...slot, timezone: safeZone(slot.timezone) }));
    zone = safeZone(slots.find((slot) => slot.isActive)?.timezone ?? slots[0]?.timezone);
  } catch (error) {
    return { ...blank, error: describeError(error, "Could not load this tutor's slots.") };
  }

  const weekStart = weekStartIn(weekOf, zone);
  const weekEnd = new Date(weekStart.getTime() + 7 * 86_400_000);

  try {
    const raw = await prisma.teachingSession.findMany({
      where: { tutorId, scheduledAt: { gte: weekStart, lt: weekEnd } },
      orderBy: [{ scheduledAt: "asc" }],
      select: { ...SESSION_SELECT, ...(await feeSelect()) },
    });
    const sessions = await rowsFrom(raw as unknown as RawSession[]);
    const holding = sessions.filter((row) => holdsItsSlot(row));

    const covers = new Map<string, string[]>();
    const uncovered: SessionRow[] = [];
    for (const session of holding) {
      const matched = slots.filter((slot) => slotCovers(slot, session, inZone));
      if (matched.length === 0) {
        uncovered.push(session);
        continue;
      }
      for (const slot of matched) {
        covers.set(slot.id, [...(covers.get(slot.id) ?? []), session.id]);
      }
    }

    /**
     * Double bookings inside the week.
     *
     * `findConflicts` is handed the whole week each time and skips the
     * candidate's own id, so a session is never reported as clashing with
     * itself. Both directions appear, which is correct for a report: an
     * operator fixing one end wants to find the row from either side.
     */
    const windows: SessionWindow[] = holding.map((row) => ({
      id: row.id,
      scheduledAt: row.scheduledAt,
      durationMinutes: row.durationMinutes,
      status: row.status,
      tutorId: row.tutorId,
      studentId: row.studentId,
    }));
    const conflicts: Array<{ sessionId: string; conflict: Conflict }> = [];
    for (const window of windows) {
      for (const conflict of findConflicts(window, windows)) {
        conflicts.push({ sessionId: window.id, conflict });
      }
    }

    return {
      tutorId,
      tutorName,
      zone,
      slots: slots.map((slot) => ({ ...slot, covers: covers.get(slot.id) ?? [] })),
      sessions,
      uncovered,
      conflicts,
      weekStart,
      weekEnd,
      error: null,
    };
  } catch (error) {
    return {
      ...blank,
      tutorName,
      zone,
      weekStart,
      weekEnd,
      slots: slots.map((slot) => ({ ...slot, covers: [] })),
      error: describeError(error, "Could not load this tutor's week."),
    };
  }
}

/* -------------------------------------------------------------------------- */
/* Pickers                                                                    */
/* -------------------------------------------------------------------------- */

const PICK_LIMIT = 300;

export async function listTutorPicks(): Promise<PersonPick[]> {
  try {
    const rows = await prisma.tutor.findMany({
      where: { deletedAt: null },
      orderBy: { displayName: "asc" },
      take: PICK_LIMIT,
      select: { id: true, displayName: true },
    });
    return rows.map((row) => ({ id: row.id, name: row.displayName }));
  } catch {
    return [];
  }
}

export async function listStudentPicks(): Promise<PersonPick[]> {
  try {
    const rows = await prisma.user.findMany({
      where: { deletedAt: null, accountType: "student" },
      orderBy: [{ firstName: "asc" }, { username: "asc" }],
      take: PICK_LIMIT,
      select: { id: true, firstName: true, lastName: true, username: true },
    });
    return rows.map((row) => ({ id: row.id, name: personName(row) }));
  } catch {
    return [];
  }
}

/**
 * Everything a tutor or student already has booked around an instant.
 *
 * Used by create and reschedule to feed `findConflicts`. Fetched as a window
 * around the candidate rather than "all of their sessions": the conflict
 * detector only ever compares overlapping ranges, so a day either side is
 * every row that could possibly matter and the query stays bounded.
 */
export async function neighbouringSessions(input: {
  tutorId: string;
  studentId: string | null;
  at: Date;
  durationMinutes: number;
}): Promise<SessionWindow[]> {
  const pad = 86_400_000;
  const rows = await prisma.teachingSession.findMany({
    where: {
      OR: [
        { tutorId: input.tutorId },
        ...(input.studentId ? [{ studentId: input.studentId }] : []),
      ],
      scheduledAt: {
        gte: new Date(input.at.getTime() - pad),
        lte: new Date(input.at.getTime() + input.durationMinutes * 60_000 + pad),
      },
    },
    select: {
      id: true,
      scheduledAt: true,
      durationMinutes: true,
      status: true,
      tutorId: true,
      studentId: true,
    },
  });
  return rows;
}

/**
 * Everything `planPackageSessions` needs to turn a paid package into a
 * calendar: the package, the tutor's slots, the calendar already booked, and
 * both people's zones.
 *
 * Read in one place so the preview and the confirm are built from the same
 * facts. A preview drawn from one set of slots and saved against another is a
 * family told a time nobody is free at.
 */
export type PackageScheduleInputs = {
  packageId: string;
  tutorId: string;
  studentId: string | null;
  subject: string;
  sessionsTotal: number;
  sessionsUsed: number;
  status: string;
  tutorName: string;
  tutorZone: string;
  studentZone: string;
  slots: SlotRow[];
  existing: SessionWindow[];
};

export async function packageScheduleInputs(
  packageId: string,
): Promise<{ inputs: PackageScheduleInputs | null; error: string | null }> {
  try {
    const pkg = await prisma.tuitionPackage.findUnique({
      where: { id: packageId },
      select: {
        id: true,
        tutorId: true,
        studentId: true,
        subject: true,
        sessionsTotal: true,
        sessionsUsed: true,
        status: true,
        tutor: { select: { displayName: true } },
      },
    });
    if (!pkg) return { inputs: null, error: "That package no longer exists." };
    if (!pkg.tutorId) {
      return {
        inputs: null,
        error: "This package has no tutor, so there is nobody to schedule. Transfer it to a tutor first.",
      };
    }

    const [slots, existing, book] = await Promise.all([
      prisma.tutorAvailability.findMany({
        where: { tutorId: pkg.tutorId },
        orderBy: [{ dayOfWeek: "asc" }, { startTime: "asc" }],
        select: {
          id: true,
          tutorId: true,
          dayOfWeek: true,
          startTime: true,
          endTime: true,
          timezone: true,
          mode: true,
          isActive: true,
          effectiveFrom: true,
          effectiveTo: true,
        },
      }),
      prisma.teachingSession.findMany({
        where: {
          OR: [
            { tutorId: pkg.tutorId },
            ...(pkg.studentId ? [{ studentId: pkg.studentId }] : []),
          ],
        },
        select: {
          id: true,
          scheduledAt: true,
          durationMinutes: true,
          status: true,
          tutorId: true,
          studentId: true,
        },
      }),
      zonesFor([pkg.tutorId], pkg.studentId ? [pkg.studentId] : []),
    ]);

    const normalised = slots.map((slot) => ({ ...slot, timezone: safeZone(slot.timezone) }));

    return {
      inputs: {
        packageId: pkg.id,
        tutorId: pkg.tutorId,
        studentId: pkg.studentId,
        subject: pkg.subject ?? "Tuition",
        sessionsTotal: pkg.sessionsTotal,
        sessionsUsed: pkg.sessionsUsed,
        status: pkg.status,
        tutorName: pkg.tutor?.displayName ?? "—",
        tutorZone: tutorZoneOf(book, pkg.tutorId),
        studentZone: studentZoneOf(book, pkg.studentId),
        slots: normalised,
        existing,
      },
      error: null,
    };
  } catch (error) {
    return { inputs: null, error: describeError(error, "Could not read that package.") };
  }
}

/** The sentence a conflict list reads as, for an action's `{ error }`. */
export function describeConflicts(conflicts: readonly Conflict[], zone: string): string {
  return conflicts
    .map((conflict) => `${conflict.reason} (${inZone(conflict.with.scheduledAt, zone).label})`)
    .join(" ");
}

export type { Conflict, SessionWindow };
