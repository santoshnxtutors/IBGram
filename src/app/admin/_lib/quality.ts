import "server-only";

import { prisma } from "@/lib/db";
import {
  QUALITY_COMPONENTS,
  computeQualityScore,
  readMissingInputs,
  type QualityInputKey,
  type QualityResult,
} from "@/lib/tutors/quality-score";
import {
  COMPLETENESS_CHECKS,
  QUALITY_COMPONENT_SOURCES,
  RESPONSE_SAMPLE_SIZE,
  TEACHING_SAMPLE_SIZE,
  loadQualityInputs,
  type QualityInputBreakdown,
} from "@/lib/quality/inputs";

import { isMissingTableError, type StaffContext } from "./access";
import { isMissingColumnError } from "./sessions";
import { AuditRequiredError, mutate, mutateAs, type MutateInput } from "./audit";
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

export {
  COMPLETENESS_CHECKS,
  QUALITY_COMPONENT_SOURCES,
  RESPONSE_SAMPLE_SIZE,
  TEACHING_SAMPLE_SIZE,
  loadQualityInputs,
  type QualityInputBreakdown,
};

/**
 * The database side of the tutor quality score.
 *
 * The arithmetic lives in `@/lib/tutors/quality-score`, which is pure. This
 * module does three things and nothing else: read the real inputs for a tutor,
 * persist the result, and read the board back out.
 */


/** Bands are 1–7, so the board's distribution rail has seven buckets. */
const BANDS = [1, 2, 3, 4, 5, 6, 7] as const;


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
 *
 * `as` is for callers with no staff session — the scheduled sweep — which
 * attribute the write to a system actor instead of being refused.
 */
export async function recomputeQuality(tutorId: string, as?: StaffContext): Promise<QualityResult | null> {
  const breakdown = await loadQualityInputs(tutorId);
  if (!breakdown) return null;

  const result = computeQualityScore(breakdown.inputs);
  const row = toRow(tutorId, result);

  try {
    const before = await prisma.tutorQuality.findUnique({ where: { tutorId } });
    const write: MutateInput<unknown> = {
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
    };
    await (as ? mutateAs(as, write) : mutate(write));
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
export async function recomputeAll({ limit = 200, as }: { limit?: number; as?: StaffContext } = {}): Promise<RecomputeSummary> {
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
      const result = await recomputeQuality(candidate.id, as);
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
