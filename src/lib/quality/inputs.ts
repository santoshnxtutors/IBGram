import "server-only";

import { prisma } from "@/lib/db";
import { isMissingColumnError, isMissingTableError } from "@/lib/db-errors";
import { computeTeachingQuality, toQualityTally } from "@/lib/sessions/quality";
import {
  COMPLAINTS_INPUT,
  QUALITY_COMPONENTS,
  type QualityInputs,
  type VerificationState,
} from "@/lib/tutors/quality-score";

/**
 * Reading the real inputs behind a tutor's quality score. Shared by the admin
 * quality board and the tutor's own standing page, so neither imports the
 * other's internals. The arithmetic lives in `@/lib/tutors/quality-score`.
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

export type QualityInputBreakdown = {
  inputs: QualityInputs;
  /** Which completeness checks the tutor has not met, for the "why" column. */
  completenessGaps: string[];
};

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
  /** Demo asks answered, in minutes (`DemoBooking.answeredAt`): replies too. */
  demoGaps: readonly number[] = [],
): number | null {
  const waitingSince = new Map<string, Date>();
  const gaps: number[] = [...demoGaps];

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
          id: true,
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

  /**
   * Phase 14's recorded attribution (`TeachingSession.cancelledBy`), read
   * separately so that before the column exists teaching quality is still
   * measured from `cancelledById` exactly as before. The recorded cause wins
   * over the clicker: a tutor cancelling at the family's request is "student".
   */
  const cancelledIds = taughtClasses.filter((row) => row.status === "cancelled").map((row) => row.id);
  const attributed = new Map<string, string>();
  if (cancelledIds.length > 0) {
    const rows = await prisma.teachingSession
      .findMany({ where: { id: { in: cancelledIds }, cancelledBy: { not: null } }, select: { id: true, cancelledBy: true } })
      .catch((error: unknown) => {
        if (isMissingColumnError(error)) return [];
        throw error;
      });
    for (const row of rows) if (row.cancelledBy) attributed.set(row.id, row.cancelledBy);
  }
  const recordedCause = (id: string): "tutor" | "student" | "operations" | null => {
    const value = attributed.get(id);
    if (value === "tutor" || value === "student") return value;
    return value ? "operations" : null;
  };

  /**
   * The demo response clock (phase15/130): how long the tutor took to answer a
   * family's demo ask is a reply like a chat reply, so it joins the same
   * median. Read separately so that before the column exists reply speed is
   * measured from chat alone, exactly as before.
   */
  const demoAnswers = tutor.userId
    ? await prisma.demoBooking
        .findMany({
          where: { tutorId: tutor.userId, answeredAt: { not: null } },
          select: { createdAt: true, answeredAt: true },
          orderBy: { answeredAt: "desc" },
          take: RESPONSE_SAMPLE_SIZE,
        })
        .catch((error: unknown) => {
          if (isMissingColumnError(error)) return [];
          throw error;
        })
    : [];
  const demoGaps = demoAnswers.flatMap((row) =>
    row.answeredAt ? [(row.answeredAt.getTime() - row.createdAt.getTime()) / 60_000] : [],
  );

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
      ? medianResponseMinutes([...messages].reverse(), tutor.userId, demoGaps)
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
            recordedCause(row.id) ??
            (row.cancelledById === null
              ? null
              : row.cancelledById === tutor.userId
                ? "tutor"
                : row.cancelledById === row.studentId
                  ? "student"
                  : "operations"),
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
