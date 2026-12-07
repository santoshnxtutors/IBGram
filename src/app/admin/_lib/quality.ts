import "server-only";

import { prisma } from "@/lib/db";
import {
  COMPLAINTS_INPUT,
  QUALITY_COMPONENTS,
  computeQualityScore,
  readMissingInputs,
  type QualityInputKey,
  type QualityInputs,
  type QualityResult,
  type VerificationState,
} from "@/lib/tutors/quality-score";

import { computeTeachingQuality, toQualityTally } from "@/lib/sessions/quality";

import { isMissingTableError } from "./access";
import { isMissingColumnError } from "./sessions";
import { AuditRequiredError, mutate } from "./audit";
import {
  DEFAULT_PAGE_SIZE,
  clampPage,
  offsetFor,
  parseMultiSort,
  parsePage,
  toPrismaOrderBy,
  type MultiSortState,
  type PageState,
  type QueryInput,
} from "../_ui/ledger-state";

/**
 * The database side of the tutor quality score.
 *
 * The arithmetic lives in `@/lib/tutors/quality-score`, which is pure. This
 * module does three things and nothing else: read the real inputs for a tutor,
 * persist the result, and read the board back out.
 */

/**
 * The twelve profile fields the completeness check asks for.
 *
 * A fixed checklist rather than "count the non-null columns": the point of the
 * number is to be actionable — a tutor on 7 of 12 can be told which five are
 * missing — and a reflected column count would drift every time somebody added
 * a field to the model.
 */
export const COMPLETENESS_CHECKS = 12;

/**
 * How many recent messages the response-time median is taken over.
 *
 * ponytail: a window, not the whole history. One bounded query beats a
 * per-conversation aggregate, and a tutor's median over their last few hundred
 * messages is the number anybody actually wants. If the window ever needs to be
 * a true lifetime median, that is a materialised column, not a bigger `take`.
 */
export const RESPONSE_SAMPLE_SIZE = 400;

/**
 * How many recent classes the teaching-quality bands are computed from.
 *
 * A window, not the whole history: a tutor who taught badly two years ago and
 * well ever since should be scored on the latter, and an unbounded read would
 * grow without limit on the busiest tutors — the ones whose page is opened
 * most.
 */
export const TEACHING_SAMPLE_SIZE = 200;

/** Bands are 1–7, so the board's distribution rail has seven buckets. */
const BANDS = [1, 2, 3, 4, 5, 6, 7] as const;

export type QualityInputBreakdown = {
  inputs: QualityInputs;
  /** Which completeness checks the tutor has not met, for the "why" column. */
  completenessGaps: string[];
};

export type TutorQualityRow = {
  tutorId: string;
  tutorName: string;
  tutorSlug: string;
  tutorStatus: string;
  band: number;
  score: number;
  verificationScore: number;
  completenessScore: number;
  responseScore: number;
  conversionScore: number;
  attendanceScore: number;
  reviewScore: number;
  teachingScore: number;
  complaintPenalty: number;
  missingInputs: QualityInputKey[];
  computedAt: Date;
};

export type QualityBoard = {
  rows: TutorQualityRow[];
  total: number;
  sort: MultiSortState;
  page: PageState;
  /** Band -> how many tutors sit in it, for the metric rail. */
  distribution: Record<number, number>;
  /** Live tutors with no computed row at all. The honest "we don't know" count. */
  neverComputed: number;
  /** Set when the Phase 3 tables are not migrated yet; the page says so plainly. */
  unavailable: boolean;
};

/** Columns a URL may order the board by — the same allow-list discipline as the surfaces. */
export const QUALITY_SORT_KEYS = [
  "band",
  "score",
  "verificationScore",
  "completenessScore",
  "responseScore",
  "conversionScore",
  "attendanceScore",
  "reviewScore",
  "teachingScore",
  "complaintPenalty",
  "computedAt",
] as const;

/**
 * Worst band first.
 *
 * The board exists to find the tutors who need work, so the default order is
 * the queue, not a leaderboard. `score` breaks ties inside a band and `tutorId`
 * makes the order total — without a unique tiebreak, two rows with identical
 * scores can swap between pages and a row is skipped or shown twice.
 */
const DEFAULT_ORDER = [{ band: "asc" }, { score: "asc" }, { tutorId: "asc" }] as const;

/* -------------------------------------------------------------------------- */
/* Reading the inputs                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Collapse a tutor's document rows into one verification state.
 *
 * Precedence is deliberate and runs worst-first: one rejected document is the
 * headline whatever else cleared, because that is the finding a reviewer made.
 * No rows at all returns null, which the caller turns into the legacy
 * `Tutor.verified` boolean or an unmeasured input — never a zero.
 */
function verificationStateFrom(counts: Record<string, number>): VerificationState | null {
  const at = (status: string) => (Object.hasOwn(counts, status) ? counts[status]! : 0);
  const rejected = at("rejected");
  const moreNeeded = at("more-needed");
  const pending = at("pending");
  const approved = at("approved");

  if (rejected > 0) return "rejected";
  if (moreNeeded > 0) return "more-needed";
  if (approved > 0 && pending > 0) return "partial";
  if (approved > 0) return "approved";
  if (pending > 0) return "pending";
  return null;
}

/**
 * Median gap, in minutes, between a student's message and the tutor's reply.
 *
 * Median rather than mean because one holiday turns a mean into nonsense while
 * leaving the median where it belongs. Messages arrive oldest-first within the
 * window; only a student -> tutor transition counts, so a tutor sending three
 * messages in a row is one response, not three.
 */
function medianResponseMinutes(
  messages: Array<{ conversationId: string | null; senderId: string; createdAt: Date }>,
  tutorUserId: string,
): number | null {
  const waitingSince = new Map<string, Date>();
  const gaps: number[] = [];

  for (const message of messages) {
    /**
     * A message with no conversation is thread-native — Phase 7 made
     * `Message.conversationId` nullable so that support, team and broadcast
     * threads, which have no `Conversation` behind them, can hold messages at
     * all.
     *
     * Skipped rather than cast away. The caller's `where` already requires a
     * conversation, so in practice this never fires — but writing `!` here
     * would mean that the day somebody widens that query, every thread-native
     * message would share a single `undefined` key in the map below and a
     * tutor's response time would be computed across unrelated threads. The
     * type admits null now; the function should too.
     */
    const conversationId = message.conversationId;
    if (!conversationId) continue;

    if (message.senderId === tutorUserId) {
      const since = waitingSince.get(conversationId);
      if (since) {
        gaps.push((message.createdAt.getTime() - since.getTime()) / 60_000);
        waitingSince.delete(conversationId);
      }
      continue;
    }
    // First unanswered inbound message in this thread starts the clock. A
    // student sending five messages while waiting is still one wait.
    if (!waitingSince.has(conversationId)) {
      waitingSince.set(conversationId, message.createdAt);
    }
  }

  if (gaps.length === 0) return null;
  gaps.sort((a, b) => a - b);
  const middle = Math.floor(gaps.length / 2);
  const median = gaps.length % 2 === 0 ? (gaps[middle - 1]! + gaps[middle]!) / 2 : gaps[middle]!;
  // A clock skew between rows could in principle produce a negative gap; the
  // pure function treats <= 0 as instant, but keeping it non-negative here means
  // the stored input reads as a measurement rather than a glitch.
  return Math.max(median, 0);
}

function countsByStatus(rows: Array<{ status: string; _count: { _all: number } }>): Record<string, number> {
  const out: Record<string, number> = Object.create(null);
  for (const row of rows) out[row.status] = row._count._all;
  return out;
}

/**
 * Everything the score needs for one tutor, read from the real tables.
 *
 * Returns null when the tutor does not exist or is soft-deleted — a deleted
 * tutor has no quality score to speak of.
 */
export async function loadQualityInputs(
  tutorId: string,
  now: Date = new Date(),
): Promise<QualityInputBreakdown | null> {
  const tutor = await prisma.tutor.findFirst({
    where: { id: tutorId, deletedAt: null },
    select: {
      id: true,
      userId: true,
      verified: true,
      headline: true,
      bio: true,
      about: true,
      avatarUrl: true,
      experienceYears: true,
      hourlyRate: true,
      email: true,
      phone: true,
      profile: { select: { education: true, methodology: true } },
      _count: { select: { subjects: true, curriculums: true, locations: true, availability: true } },
    },
  });
  if (!tutor) return null;

  const hasText = (value: string | null | undefined) => Boolean(value && value.trim().length > 0);
  const checks: Array<[string, boolean]> = [
    ["Headline", hasText(tutor.headline)],
    ["Bio", hasText(tutor.bio) || hasText(tutor.about)],
    ["Photo", hasText(tutor.avatarUrl)],
    ["Years of experience", tutor.experienceYears !== null && tutor.experienceYears > 0],
    ["Hourly rate", tutor.hourlyRate !== null],
    ["Contact details", hasText(tutor.email) || hasText(tutor.phone)],
    ["At least one subject", tutor._count.subjects > 0],
    ["At least one curriculum", tutor._count.curriculums > 0],
    ["At least one location", tutor._count.locations > 0],
    ["Availability", tutor._count.availability > 0],
    ["Education", hasText(tutor.profile?.education)],
    ["Teaching method", hasText(tutor.profile?.methodology)],
  ];
  // A mismatch here would silently change what "9 of 12" means, and the stored
  // score would stop being comparable with older rows.
  if (checks.length !== COMPLETENESS_CHECKS) {
    throw new Error(
      `Completeness checklist has ${checks.length} entries but COMPLETENESS_CHECKS is ${COMPLETENESS_CHECKS}.`,
    );
  }

  const [
    verificationCounts,
    reviewStats,
    demoRequestCounts,
    bookingCounts,
    messages,
    taughtClasses,
  ] = await Promise.all([
    // TutorVerification is a Phase 3 table. Until the migration is applied the
    // query raises P2021, and the legacy `Tutor.verified` boolean below is the
    // real verification signal this database already has.
    prisma.tutorVerification
      .groupBy({ by: ["status"], where: { tutorId }, _count: { _all: true } })
      .catch((error: unknown) => {
        if (isMissingTableError(error)) return null;
        throw error;
      }),
    prisma.tutorReview.aggregate({
      where: { tutorId, status: "published" },
      _avg: { rating: true },
      _count: { _all: true },
    }),
    prisma.demoRequest.groupBy({ by: ["status"], where: { tutorId }, _count: { _all: true } }),
    tutor.userId
      ? prisma.demoBooking.groupBy({
          by: ["status"],
          // Only slots that have come due: a confirmed demo next Tuesday is not
          // a no-show, and counting it as one would punish a tutor for having a
          // full calendar.
          where: { tutorId: tutor.userId, scheduledAt: { lt: now } },
          _count: { _all: true },
        })
      : Promise.resolve([]),
    tutor.userId
      ? prisma.message.findMany({
          where: {
            conversation: { tutorId: tutor.userId },
            deletedAt: null,
            // A system message carries a sender id but nobody typed it, so
            // counting one as a reply would credit the tutor for a meet card
            // the platform posted.
            kind: { not: "system" },
          },
          select: { conversationId: true, senderId: true, createdAt: true },
          // Newest first to take a RECENT window, then reversed below so the
          // walk sees them in the order they were sent.
          orderBy: { createdAt: "desc" },
          take: RESPONSE_SAMPLE_SIZE,
        })
      : Promise.resolve([]),
    /**
     * Phase 8: the classes this tutor has actually taught.
     *
     * `scheduledAt: { lt: now }` for the same reason the demo query has it — a
     * class next Tuesday is not an incomplete one, and counting it would
     * punish a tutor for having a full calendar. `computeTeachingQuality`
     * deliberately takes no clock, so this filter is the caller's job.
     *
     * Caught rather than thrown: `TeachingSession` is a Phase 8 table, and
     * until that migration runs this raises P2021. Returning `[]` makes
     * teaching quality *unmeasured* for every tutor, which drops the component
     * out of the formula entirely — so an unmigrated environment scores
     * exactly as it did before Phase 8 rather than scoring every tutor zero on
     * teaching. Letting it escape would 500 the whole quality board.
     */
    prisma.teachingSession
      .findMany({
        where: { tutorId, scheduledAt: { lt: now } },
        select: {
          status: true,
          scheduledAt: true,
          durationMinutes: true,
          startedAt: true,
          cancelledById: true,
          studentId: true,
          lessonNotes: { select: { topicsCovered: true, homework: true }, take: 1 },
          attendance: { select: { role: true, status: true } },
        },
        orderBy: { scheduledAt: "desc" },
        take: TEACHING_SAMPLE_SIZE,
      })
      .catch((error: unknown) => {
        if (isMissingTableError(error) || isMissingColumnError(error)) return [];
        throw error;
      }),
  ]);

  const documentState = verificationCounts ? verificationStateFrom(countsByStatus(verificationCounts)) : null;
  // No documents on file: the legacy boolean is the only verification fact this
  // database holds. False is not "rejected" — nobody looked — so it stays
  // unmeasured rather than scoring zero.
  const verification: VerificationState | null = documentState ?? (tutor.verified ? "approved" : null);

  const demoRequests = countsByStatus(demoRequestCounts);
  const requestDelivered = Object.hasOwn(demoRequests, "completed") ? demoRequests.completed! : 0;
  const requestCancelled = Object.hasOwn(demoRequests, "cancelled") ? demoRequests.cancelled! : 0;
  // Denominator is outcomes, not requests. A pile of untouched "new" rows is our
  // backlog, and billing it to the tutor would make the score measure us.
  const requestOutcomes = requestDelivered + requestCancelled;

  const bookings = countsByStatus(bookingCounts);
  const attended = Object.hasOwn(bookings, "completed") ? bookings.completed! : 0;
  const missed = Object.hasOwn(bookings, "cancelled") ? bookings.cancelled! : 0;
  const cameDue = attended + missed;

  const inputs: QualityInputs = {
    verification,
    completeness: { n: checks.filter(([, met]) => met).length, of: COMPLETENESS_CHECKS },
    medianResponseMinutes: tutor.userId
      ? medianResponseMinutes([...messages].reverse(), tutor.userId)
      : null,
    conversion: { n: requestDelivered, of: requestOutcomes },
    attendance: { n: attended, of: cameDue },
    review: { average: reviewStats._avg.rating, count: reviewStats._count._all },
    /**
     * Phase 8 teaching quality, as a tally.
     *
     * `cancelledById` is resolved into a reason here because
     * `computeTeachingQuality` must not know about Prisma: a cancellation the
     * TUTOR caused counts against them, and one the family caused must not.
     * An unknown canceller stays `null`, which the band treats as not
     * attributable rather than guessing against the tutor.
     *
     * `toQualityTally` returns `null` when nothing was measurable, and `null`
     * lands in `missingInputs` instead of scoring zero — so a tutor who has
     * taught nothing is unmeasured on teaching, not bottom of the table.
     */
    teaching: toQualityTally(
      computeTeachingQuality({
        sessions: taughtClasses.map((row) => ({
          status: row.status,
          scheduledAt: row.scheduledAt,
          durationMinutes: row.durationMinutes,
          startedAt: row.startedAt,
          cancelledBy:
            row.cancelledById === null
              ? null
              : row.cancelledById === tutor.userId
                ? "tutor"
                : row.cancelledById === row.studentId
                  ? "student"
                  : "operations",
          note: row.lessonNotes[0] ?? null,
          studentAttendance:
            (row.attendance.find((mark) => mark.role === "student")?.status as
              | "present"
              | "absent"
              | "late"
              | "excused"
              | undefined) ?? null,
        })),
        reviews: [],
      }),
    ),
    // No complaint record exists in this schema. Reporting it as unmeasured is
    // the honest answer: a hard-coded 0 would claim we had checked and found
    // none. The penalty stays neutral until a complaint table exists, at which
    // point this is the one line that changes.
    complaints: null,
  };

  return { inputs, completenessGaps: checks.filter(([, met]) => !met).map(([label]) => label) };
}

/* -------------------------------------------------------------------------- */
/* Writing                                                                    */
/* -------------------------------------------------------------------------- */

function toRow(tutorId: string, result: QualityResult) {
  const at = (key: (typeof QUALITY_COMPONENTS)[number]) => result.componentScores[key] ?? 0;
  return {
    tutorId,
    band: result.band,
    score: result.score,
    // An unmeasured component stores 0 because the column is a non-nullable
    // Float — `missingInputs` is what tells the reader that the 0 means "not
    // measured" rather than "measured at zero", and the board renders the pair
    // together so the two are never confused.
    verificationScore: at("verification"),
    completenessScore: at("completeness"),
    responseScore: at("response"),
    conversionScore: at("conversion"),
    attendanceScore: at("attendance"),
    reviewScore: at("review"),
    teachingScore: at("teaching"),
    complaintPenalty: result.complaintPenalty,
    missingInputs: result.missingInputs,
    computedAt: new Date(),
  };
}

/**
 * Recompute and store one tutor's quality score.
 *
 * Returns the computed result even when it could not be stored, so a caller
 * that wants to show the band right now is not blocked on the migration.
 * Returns null only when there is no such live tutor.
 */
export async function recomputeQuality(tutorId: string): Promise<QualityResult | null> {
  const breakdown = await loadQualityInputs(tutorId);
  if (!breakdown) return null;

  const result = computeQualityScore(breakdown.inputs);
  const row = toRow(tutorId, result);

  try {
    const before = await prisma.tutorQuality.findUnique({ where: { tutorId } });
    await mutate({
      action: "tutor.quality.compute",
      entityType: "TutorQuality",
      entityId: tutorId,
      before: before ?? null,
      after: row,
      metadata: { missingInputs: result.missingInputs, completenessGaps: breakdown.completenessGaps },
      run: (tx) =>
        tx.tutorQuality.upsert({
          where: { tutorId },
          create: row,
          update: row,
        }),
    });
  } catch (error) {
    /**
     * The table or a column is not migrated yet. Letting either escape would
     * make this call take down whatever triggered it — approving a document,
     * say — and a derived score is not worth failing a real decision over.
     *
     * **P2022 as well as P2021, and that is a Phase 8 addition.** Phase 8 adds
     * `TutorQuality.teachingScore` (migration 002), and writing a column that
     * does not exist raises P2022, not the P2021 this originally guarded. So on
     * any environment where 002 has not run — which includes production right
     * now — recomputing a score would have thrown straight through this catch
     * and 500'd the caller. The table is there; one column is not, and those
     * are different error codes.
     */
    if (!isMissingTableError(error) && !isMissingColumnError(error)) throw error;

    /**
     * The result is still returned, deliberately — and this is a Phase 3
     * decision, not an oversight. A derived score is not worth failing the
     * real decision that triggered it, such as approving a verification
     * document. The honest cost is that nothing is stored and nothing is
     * audited, and `loadQualityBoard` reports the surface as unavailable so
     * the operator is told rather than left guessing.
     *
     * I briefly changed this to `return null` so the backfill would not count
     * an unstored tutor as processed. That was wrong: it broke a documented,
     * tested contract to fix a cosmetic count, and
     * `__tests__/quality.test.ts` caught it. The count is imperfect on an
     * unmigrated environment; the board already says so on the same screen.
     */
  }

  return result;
}

export type RecomputeSummary = {
  processed: number;
  /** Bands produced, so a backfill's effect is visible without reading the table. */
  bands: Record<number, number>;
  /** Tutor ids that threw. Reported rather than swallowed. */
  failed: string[];
};

/**
 * Backfill. Oldest-computed tutors first, so repeated runs sweep the table
 * rather than recomputing the same page.
 *
 * ponytail: sequential, one transaction and one audit row per tutor — the same
 * shape as the bulk runner, for the same reason (per-row isolation). At a few
 * hundred rows a call that is fine; a full-table nightly sweep wants a queued
 * worker, not a bigger `limit`.
 */
export async function recomputeAll({ limit = 200 }: { limit?: number } = {}): Promise<RecomputeSummary> {
  const take = Math.max(1, Math.min(Math.trunc(Number.isFinite(limit) ? limit : 200), 2000));

  let candidates: Array<{ id: string }> = [];
  try {
    // Two passes, because ordering by `{ quality: { computedAt: "asc" } }` puts
    // the rows with no quality row at all LAST in Postgres — exactly backwards
    // for a backfill, and it would make repeated runs recompute the same page
    // forever while never touching a tutor who has never been scored.
    const never = await prisma.tutor.findMany({
      where: { deletedAt: null, quality: { is: null } },
      select: { id: true },
      orderBy: { createdAt: "asc" },
      take,
    });
    const stalest =
      never.length >= take
        ? []
        : await prisma.tutor.findMany({
            where: { deletedAt: null, quality: { isNot: null } },
            select: { id: true },
            orderBy: { quality: { computedAt: "asc" } },
            take: take - never.length,
          });
    candidates = [...never, ...stalest];
  } catch (error) {
    // Same reasoning as above: P2022 for an unmigrated COLUMN, not just P2021
    // for an unmigrated table. A backfill that throws here takes down the
    // whole job rather than reporting nothing to do.
    if (!isMissingTableError(error) && !isMissingColumnError(error)) throw error;
    return { processed: 0, bands: {}, failed: [] };
  }

  const summary: RecomputeSummary = { processed: 0, bands: {}, failed: [] };
  for (const candidate of candidates) {
    try {
      const result = await recomputeQuality(candidate.id);
      if (!result) continue;
      summary.processed += 1;
      summary.bands[result.band] = (Object.hasOwn(summary.bands, result.band) ? summary.bands[result.band]! : 0) + 1;
    } catch (error) {
      // No staff context is a caller mistake, not bad data: swallowing it would
      // report "200 tutors failed" when the real answer is that the backfill
      // was invoked without a session to attribute the writes to.
      if (error instanceof AuditRequiredError) throw error;
      // One tutor with odd data must not abort the rest of the backfill; the id
      // comes back in `failed` so it can be looked at on its own.
      summary.failed.push(candidate.id);
    }
  }
  return summary;
}

/* -------------------------------------------------------------------------- */
/* Reading the board                                                          */
/* -------------------------------------------------------------------------- */

/**
 * The ranking board's rows, plus the counts the rail shows.
 *
 * Read-only on purpose: a GET that recomputed would write on every page view,
 * and a board that silently changed what it was measuring as you paged through
 * it would be unreadable. Staleness is shown instead, per row.
 */
export async function loadQualityBoard(query: QueryInput): Promise<QualityBoard> {
  const sort = parseMultiSort(query, QUALITY_SORT_KEYS);
  const page = parsePage(query, DEFAULT_PAGE_SIZE);
  const empty: QualityBoard = {
    rows: [],
    total: 0,
    sort,
    page,
    distribution: {},
    neverComputed: 0,
    unavailable: true,
  };

  try {
    const orderBy = sort.length > 0 ? [...toPrismaOrderBy(sort), { tutorId: "asc" as const }] : [...DEFAULT_ORDER];
    // Counted first so the page can be clamped before the offset is used: a
    // `?page=900` on a two-page board would otherwise return an empty table
    // instead of the last page.
    const total = await prisma.tutorQuality.count({ where: { tutor: { deletedAt: null } } });
    const clamped = clampPage(page, total);

    const [rows, grouped, liveTutors] = await Promise.all([
      prisma.tutorQuality.findMany({
        where: { tutor: { deletedAt: null } },
        orderBy,
        skip: offsetFor(clamped),
        take: clamped.pageSize,
        select: {
          tutorId: true,
          band: true,
          score: true,
          verificationScore: true,
          completenessScore: true,
          responseScore: true,
          conversionScore: true,
          attendanceScore: true,
          reviewScore: true,
          teachingScore: true,
          complaintPenalty: true,
          missingInputs: true,
          computedAt: true,
          tutor: { select: { displayName: true, slug: true, status: true } },
        },
      }),
      prisma.tutorQuality.groupBy({
        by: ["band"],
        where: { tutor: { deletedAt: null } },
        _count: { _all: true },
      }),
      prisma.tutor.count({ where: { deletedAt: null, quality: { is: null } } }),
    ]);

    const distribution: Record<number, number> = {};
    for (const band of BANDS) distribution[band] = 0;
    for (const entry of grouped) {
      // A band outside 1–7 should be impossible, but a row written before the
      // clamp existed would otherwise add a phantom bucket to the rail.
      if (Object.hasOwn(distribution, entry.band)) distribution[entry.band] = entry._count._all;
    }

    return {
      rows: rows.map((row) => ({
        tutorId: row.tutorId,
        tutorName: row.tutor.displayName,
        tutorSlug: row.tutor.slug,
        tutorStatus: row.tutor.status,
        band: row.band,
        score: row.score,
        verificationScore: row.verificationScore,
        completenessScore: row.completenessScore,
        responseScore: row.responseScore,
        conversionScore: row.conversionScore,
        attendanceScore: row.attendanceScore,
        reviewScore: row.reviewScore,
        teachingScore: row.teachingScore,
        complaintPenalty: row.complaintPenalty,
        missingInputs: readMissingInputs(row.missingInputs),
        computedAt: row.computedAt,
      })),
      total,
      sort,
      page: clamped,
      distribution,
      neverComputed: liveTutors,
      unavailable: false,
    };
  } catch (error) {
    /**
     * `teachingScore` is added by `database/migrations/phase8/002-...sql`, and
     * selecting it on a database where that has not run raises **P2022**, not
     * the P2021 everyone guards for — the table is there, one column is not.
     *
     * Without this the whole quality board would 500 on an unmigrated
     * environment, taking down a Phase 3 surface that was working perfectly,
     * because Phase 8 added a column to it. Matched by code, never by message
     * text, because driver prose is not an API.
     */
    if (isMissingTableError(error) || isMissingColumnError(error)) return empty;
    throw error;
  }
}

/** The inputs that feed a component score, for the board's "why" copy. */
export const QUALITY_COMPONENT_SOURCES: Record<(typeof QUALITY_COMPONENTS)[number] | typeof COMPLAINTS_INPUT, string> =
  {
    verification: "Documents on the verification desk, falling back to the legacy verified flag.",
    completeness: `${COMPLETENESS_CHECKS} profile checks: headline, bio, photo, experience, rate, contact, subjects, curricula, locations, availability, education, method.`,
    response: `Median minutes from a student's message to a reply, over the last ${RESPONSE_SAMPLE_SIZE} messages.`,
    conversion: "Demo requests delivered, out of those that reached an outcome.",
    attendance: "Booked demos that happened, out of those that came due.",
    review: "Mean published review rating, shrunk toward neutral on a small sample.",
    teaching: `Completion, punctuality, lesson-note quality and class attendance over the last ${TEACHING_SAMPLE_SIZE} classes that came due. A cancellation the family caused does not count against the tutor.`,
    complaints: "No complaint record exists in the schema yet, so this is unmeasured for everyone.",
  };
