import "server-only";

import {
  isAttendanceStatus,
  type AttendanceRecord,
  type AttendanceStatus,
} from "@/lib/student/attendance";
import { isMissingSchema } from "@/lib/student/payments";
import { ABSENT_AFTER_MINUTES } from "@/lib/studio/absent-rule";
import {
  doubtLine,
  doubtsForSessions,
  doubtsInHomework,
  type HomeworkDoubt,
} from "@/lib/studio/doubts";
import { lastSeenByRoom } from "@/lib/studio/presence-store";
import { columnReady } from "@/lib/admin/schema-ready";
import { tutorPhotos } from "@/lib/chat/shape";
import { prisma } from "@/lib/db";

/**
 * Everything the Classes page knows (studentplan.md §5, Phase S2).
 *
 * Shaped after [payments.ts](./payments.ts), which is this surface's reference
 * loader: `server-only`, one `Promise.all`, `Decimal` converted exactly once
 * with `toString()`, and a missing table caught BY CODE and reported as
 * `migrated: false` rather than thrown. `isMissingSchema` is imported from it
 * rather than copied, because two copies of that predicate is two places for
 * the P2022 case to go missing.
 *
 * ## Why this reads two tables and merges them
 *
 * A student has `DemoBooking` rows — the free trial lesson, which is how
 * almost every family starts — and `TeachingSession` rows, which are the paid
 * classes Phase 8 introduced. They are different tables with different owners
 * (`DemoBooking.tutorId` is a `User`; `TeachingSession.tutorId` is a `Tutor`),
 * and a page that reads one of them shows a student half their own timetable.
 * Which half depends on how long they have been a customer, so the bug looks
 * like "my classes are missing" to a new family and "my demo is missing" to an
 * old one.
 *
 * Merging has one trap, and it is handled: converting a demo into a real class
 * leaves BOTH rows behind, joined by `TeachingSession.bookingId`. Returned
 * naively, the student's first lesson appears twice — once as a demo and once
 * as the class it became — and the duplicate is counted again in every total
 * on the page. So the sessions are loaded first and any demo they name is
 * dropped: the session is the better row, because it is the one the Studio,
 * the attendance mark and the lesson note all hang off.
 *
 * ## Why a missing Phase 8 table does not empty the page
 *
 * `TeachingSession`, `Attendance` and `LessonNote` may not exist on a given
 * environment yet; `DemoBooking` always does. Catching both reads in one
 * `try` would mean an unmigrated `TeachingSession` hid a demo that is in the
 * database and that the student has a class in two days. So the two reads have
 * their own guards: `migrated` goes false, the demo list survives, and the
 * sections that genuinely need Phase 8 — attendance, homework, what was
 * covered — say so instead of rendering as zero.
 *
 * ## What is NOT read here
 *
 * `LessonNote.privateNote`. It is never selected, by any query in this file —
 * the schema's own comment calls it "the half the family never sees", and the
 * surest way to not leak a tutor's candid assessment of a child to that child
 * is for the column never to enter the process. The shared half is gated on
 * `sharedWithParent`, which is the flag the tutor's own note desk writes.
 */

export type StudentClassKind = "session" | "demo";

export type StudentClass = {
  id: string;
  kind: StudentClassKind;
  /**
   * The id `/studio/<id>` takes — a `TeachingSession` id, never a demo id.
   *
   * Null for a demo that has no session behind it yet, and for a class whose
   * tutor has no login: both happen on their Meet link, and a Studio URL for
   * either would be a join button that refuses the student on arrival.
   */
  studioSessionId: string | null;
  subject: string;
  tutorName: string;
  tutorPhotoUrl: string | null;
  /** For the review page, which accepts a slug or a `Tutor` id. */
  tutorSlug: string | null;
  scheduledAt: Date;
  durationMinutes: number;
  /** `scheduled` `completed` `cancelled` `no_show` `rescheduled` for a session; the `DemoBookingStatus` for a demo. */
  status: string;
  mode: string | null;
  meetLink: string | null;
  /** When the tutor actually started the class. */
  startedAt: Date | null;
  /**
   * When the tutor joined the Studio room, if they did.
   *
   * This is what makes §S2's "your tutor hasn't joined" a FACT rather than an
   * inference from a clock. A page that says it because five minutes have
   * passed is guessing, and it guesses wrong about a tutor who is teaching
   * right now with a flaky connection.
   *
   * Null, and `startedAt` with it, for a class five minutes in whose tutor
   * LiveKit has not had in the room since the start: both are stamped when
   * the class page opens, before anybody goes in.
   */
  tutorJoinedAt: Date | null;
  /** False when no room was ever opened, so absence cannot be read either way. */
  hasStudioRoom: boolean;
  /** The student's own attendance mark, once somebody has written one. */
  attendance: AttendanceStatus | null;
  /** From the tutor's lesson note, and only when they shared it. */
  topicsCovered: string | null;
  homework: string | null;
  lessonNoteId: string | null;
  /** True when a note exists but the tutor has not shared it yet. */
  noteWithheld: boolean;
  /** When this student last marked the homework done. Null for not done. */
  homeworkDoneAt: Date | null;
  /**
   * True once a review is anchored to this class, or this student has
   * reviewed its tutor at all — so the prompt stops asking.
   */
  reviewed: boolean;
  /**
   * What one session of this class is worth — `ratePerSession`, as the exact
   * decimal string Prisma gave, never a float.
   *
   * Null means the price is not in our records (a one-off class with no
   * package behind it). Null is not zero and the page must not render it as
   * "free": an invented session value is an invented cancellation fee.
   */
  sessionValue: string | null;
  currency: string;
  packageId: string | null;
  /** What cancelling this one actually cost, once it has been cancelled. */
  cancellationFee: string | null;
  cancellationNote: string | null;
  /**
   * Which side cancelled — "student" | "tutor" | "admin" | "system". Absent
   * before phase14 is applied and on demos; the page then says nothing.
   */
  cancelledBy?: string | null;
};

/** Material the tutor attached, for the §5 "resources" slot. */
export type StudentResource = {
  id: string;
  title: string;
  subject: string | null;
  /** The file's URL, or the link's. Null when the asset row is gone. */
  url: string | null;
  kind: string;
  /** The class it was attached to, when it was attached to one. */
  sessionId: string | null;
};

/**
 * A doubt this student pinned mid-lesson that the tutor turned into homework.
 *
 * Carried as a list beside the classes rather than a field on each one, which
 * is how `attendance` and `resources` already travel: the rows come from a
 * different table (`StudioEvent`) with its own migration state, and a row
 * nested inside a class would make an unmigrated Studio look like a class with
 * no doubts instead of a class whose doubts are unknown.
 */
export type StudentHomeworkDoubt = HomeworkDoubt & {
  /** The `TeachingSession` id, matching `StudentClass.id`. */
  sessionId: string;
};

export type StudentClasses = {
  /** True when the Phase 8 class tables exist on this environment. */
  migrated: boolean;
  /**
   * The instant the rows were read, which is the page's only clock.
   *
   * Taken here rather than in the page for two reasons: a React render may not
   * call `Date.now()` (`react-hooks/purity` forbids it, and the rule is right
   * — a re-render would move the instant), and the upcoming/past split has to
   * be decided against the same moment the rows were loaded at, not a later
   * one. Every other student loader in this folder returns `now` for the same
   * reason.
   */
  now: number;
  /** Demos and paid classes, deduplicated, newest first. */
  classes: StudentClass[];
  /** Every mark, for `attendanceSummary` and `attendanceGrid`. */
  attendance: AttendanceRecord[];
  resources: StudentResource[];
  /**
   * The pinned doubts that reached the homework list, with the board behind
   * each — §5.7.7's loop, closed at the student's end.
   *
   * `null` means we cannot tell, and it only happens with the class tables
   * missing: the session query reads `studioRoom`, and `StudioEvent` shipped
   * in the same migration, so a loaded page always knows. `[]` is then a fact
   * — none of this student's doubts became homework.
   *
   * Nothing here for a note the tutor has not shared, because the homework
   * text those lines are matched against is itself withheld until then.
   */
  homeworkDoubts: StudentHomeworkDoubt[] | null;
};

const EMPTY: StudentClasses = {
  migrated: false,
  now: 0,
  classes: [],
  attendance: [],
  resources: [],
  homeworkDoubts: null,
};

/** `homework.done` / `homework.undone`, as `EventLog.type`. */
export const HOMEWORK_DONE = "homework.done";
export const HOMEWORK_UNDONE = "homework.undone";

/**
 * A demo carries no price.
 *
 * Stated as a constant rather than left as a null, because "free" is a real
 * fact about a demo in this business — the booking form says so — and the
 * cancellation quote needs a session value to price against. If demos ever
 * stop being free, this constant is the one place that becomes a lookup.
 */
const DEMO_SESSION_VALUE = "0";

/**
 * What an accepted doubt's homework line starts with — read off `doubtLine`
 * rather than restated, so this filter moves with the format.
 *
 * Homework without it cannot hold a doubt, and skipping it skips the Studio
 * read, which loads every board snapshot of each class it is asked about.
 */
const DOUBT_MARK = doubtLine({ id: "", text: "", at: new Date(0), boardSnapshotId: null }).trim();

/**
 * The tutors this student has reviewed, as `Tutor` ids.
 *
 * Per tutor, not per class, because the review form is per tutor: Rate opens
 * `/review/<tutor>/`, which never learns which class it came from. The one
 * review a student leaves has to settle every prompt for that tutor, or the
 * button stays under every class they ever had.
 */
async function reviewedTutorIds(studentId: string): Promise<ReadonlySet<string>> {
  try {
    const rows = await prisma.tutorReview.findMany({
      where: { authorUserId: studentId },
      select: { tutorId: true },
      take: 200,
    });
    return new Set(rows.map((row) => row.tutorId));
  } catch (error) {
    // An ask is not a claim about the student, so "cannot tell" may ask.
    if (isMissingSchema(error)) return new Set();
    throw error;
  }
}

/**
 * The latest `homework.done`/`homework.undone` per lesson note.
 *
 * Read from `EventLog`, keyed to the lesson note, because every homework line
 * this page lists has a note but not every one has a tracked `Homework` row:
 * a note written before those rows existed, or by operations, has none, so a
 * tick kept on the row is a tick that homework could never get. An event is
 * the honest shape for it anyway — it is append-only, it keeps the change of
 * mind rather than overwriting it, and `NotificationRule` matches on
 * `EventLog.type`, so writing the event is also what tells the tutor.
 *
 * Rows arrive newest first, so the first one seen for a note is the one that
 * stands and the rest are history.
 */
export function latestHomeworkMark(
  rows: Array<{ type: string; subjectId: string | null; createdAt: Date }>,
): Map<string, Date | null> {
  const held = new Map<string, Date | null>();
  for (const row of rows) {
    if (!row.subjectId || held.has(row.subjectId)) continue;
    held.set(row.subjectId, row.type === HOMEWORK_DONE ? row.createdAt : null);
  }
  return held;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The `?month=YYYY-MM` window for Classes: the month in UTC, widened by a day
 * each side so a class near midnight in any viewer zone is still read. Null
 * for anything that is not a real month, so a bad parameter falls back to the
 * default view instead of an empty page.
 */
export function monthWindow(month: string | null | undefined): { gte: Date; lt: Date } | null {
  if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const [year, index] = month.split("-").map(Number);
  const start = Date.UTC(year!, index! - 1, 1);
  const end = Date.UTC(year!, index!, 1);
  return { gte: new Date(start - DAY_MS), lt: new Date(end + DAY_MS) };
}

/**
 * The `scheduledAt` filter: everything (newest first, capped) by default, or
 * the month window plus everything still to come when a month is asked for,
 * so paging back never empties the Upcoming list.
 */
function scheduledFilter(range: { gte: Date; lt: Date } | null, now: Date) {
  return range ? { OR: [{ scheduledAt: range }, { scheduledAt: { gte: now } }] } : {};
}

/**
 * Who cancelled each of these classes. Its own read, after asking whether the
 * column exists, so the main select keeps working before phase14 is applied.
 */
async function cancelledByOf(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0 || !(await columnReady("TeachingSession", "cancelledBy"))) return new Map();
  const rows = await prisma.teachingSession
    .findMany({ where: { id: { in: ids } }, select: { id: true, cancelledBy: true } })
    .catch(() => []);
  return new Map(rows.flatMap((row) => (row.cancelledBy ? [[row.id, row.cancelledBy] as const] : [])));
}

async function loadPhase8(
  studentId: string,
  reviewed: Promise<ReadonlySet<string>>,
  range: { gte: Date; lt: Date } | null = null,
): Promise<StudentClasses> {
  try {
    const [sessions, marks, events, links, reviewedTutors] = await Promise.all([
      prisma.teachingSession.findMany({
        where: { studentId, ...scheduledFilter(range, new Date()) },
        orderBy: { scheduledAt: "desc" },
        // A safety ceiling. Older classes are reached a month at a time.
        take: 120,
        select: {
          id: true,
          bookingId: true,
          packageId: true,
          tutorId: true,
          subject: true,
          scheduledAt: true,
          durationMinutes: true,
          mode: true,
          status: true,
          meetLink: true,
          startedAt: true,
          cancellationFee: true,
          cancellationNote: true,
          tutor: { select: { displayName: true, avatarUrl: true, slug: true, userId: true, currency: true } },
          package: { select: { ratePerSession: true, currency: true } },
          // `privateNote` is deliberately absent. See the file header.
          lessonNotes: {
            orderBy: { updatedAt: "desc" },
            take: 1,
            select: {
              id: true,
              topicsCovered: true,
              homework: true,
              sharedWithParent: true,
            },
          },
          attendance: {
            where: { userId: studentId },
            take: 1,
            select: { status: true },
          },
          // Existence only. The review's own text belongs on the public page.
          reviews: { take: 1, select: { id: true } },
          studioRoom: {
            select: {
              id: true,
              participants: {
                // An operations observer is invisible to the room and must not
                // count as the tutor having turned up.
                where: { role: "tutor", invisible: false },
                select: { userId: true, joinedAt: true, leftAt: true },
                take: 4,
              },
            },
          },
        },
      }),
      prisma.attendance.findMany({
        where: { userId: studentId, role: "student" },
        orderBy: { markedAt: "desc" },
        take: 400,
        select: {
          sessionId: true,
          status: true,
          markedAt: true,
          session: { select: { subject: true, scheduledAt: true } },
        },
      }),
      prisma.eventLog.findMany({
        where: {
          actorType: "user",
          actorId: studentId,
          type: { in: [HOMEWORK_DONE, HOMEWORK_UNDONE] },
          subjectType: "LessonNote",
        },
        orderBy: { createdAt: "desc" },
        take: 200,
        select: { type: true, subjectId: true, createdAt: true },
      }),
      prisma.resourceLink.findMany({
        where: { OR: [{ studentId }, { session: { studentId } }] },
        orderBy: { createdAt: "desc" },
        take: 60,
        select: {
          id: true,
          sessionId: true,
          resource: {
            select: {
              title: true,
              subject: true,
              kind: true,
              url: true,
              isActive: true,
              asset: { select: { url: true } },
            },
          },
        },
      }),
      reviewed,
    ]);

    const homeworkMarks = latestHomeworkMark(events);

    /**
     * The classes "your tutor hasn't joined" can be said about right now: in a
     * Studio room, five minutes in and not over (`nobodyJoined`). Only these
     * are asked who LiveKit has had in the room, so a page with none of them
     * makes no query for it.
     */
    const readAt = new Date();
    const waiting = sessions.filter((row) => {
      const late = readAt.getTime() - row.scheduledAt.getTime();
      return (
        row.status === "scheduled" &&
        row.studioRoom !== null &&
        late >= ABSENT_AFTER_MINUTES * 60_000 &&
        late < row.durationMinutes * 60_000
      );
    });

    /**
     * The follow-up reads, keyed on the session rows above and run side by
     * side because none needs another: who cancelled, one batched Studio read
     * for the doubts behind the homework, and when a tutor was last in the
     * room of each class in `waiting`.
     *
     * The Studio read is asked only about classes whose homework holds a
     * doubt-shaped line, behind the share gate: the same test the `homework`
     * field below applies (the latest note, once the tutor has shared it), so
     * an unshared note contributes no ids and no snapshot. A student whose
     * tutor never accepted a doubt makes no Studio query at all.
     */
    const [cancelledBy, doubtsBySession, tutorSeen] = await Promise.all([
      cancelledByOf(sessions.filter((row) => row.status === "cancelled").map((row) => row.id)),
      doubtsForSessions(
        sessions
          .filter((row) => {
            const note = row.lessonNotes[0];
            return note?.sharedWithParent === true && note.homework?.includes(DOUBT_MARK);
          })
          .map((row) => row.id),
      ),
      lastSeenByRoom(
        waiting.flatMap((row) => (row.studioRoom ? [row.studioRoom] : [])),
        readAt,
      ),
    ]);

    const classes: StudentClass[] = sessions.map((row) => {
      const note = row.lessonNotes[0] ?? null;
      const shared = note?.sharedWithParent === true;
      const joins = (row.studioRoom?.participants ?? [])
        .map((part) => part.joinedAt)
        .filter((at): at is Date => at instanceof Date)
        .sort((a, b) => a.getTime() - b.getTime());
      const mark = row.attendance[0]?.status;
      /**
       * Opening the class page stamps the seat and `startedAt` before "Go in",
       * so for a class in `waiting` neither says the tutor turned up. LiveKit
       * having had them in the room since the start does, which is what the
       * absent-tutor alarm goes by (`tutorIsAbsent`).
       */
      const seenAt = tutorSeen.get(row.studioRoom?.id ?? "");
      const notSeen = waiting.includes(row) && !(seenAt && seenAt >= row.scheduledAt);

      return {
        id: row.id,
        kind: "session",
        /**
         * Only when the tutor has a login. `ensureStudioRoom` cannot seat a
         * tutor without one, so a Studio link here is a Join button that
         * refuses the student on arrival and tells them the class is not on
         * their timetable. Without it the row falls back to the meeting link.
         */
        studioSessionId: row.tutor.userId ? row.id : null,
        subject: row.subject,
        tutorName: row.tutor.displayName,
        tutorPhotoUrl: row.tutor.avatarUrl,
        tutorSlug: row.tutor.slug,
        scheduledAt: row.scheduledAt,
        durationMinutes: row.durationMinutes,
        status: row.status,
        mode: row.mode,
        meetLink: row.meetLink,
        startedAt: notSeen ? null : row.startedAt,
        tutorJoinedAt: notSeen ? null : (joins[0] ?? null),
        hasStudioRoom: row.studioRoom !== null,
        attendance: isAttendanceStatus(mark) ? mark : null,
        topicsCovered: shared ? (note?.topicsCovered ?? null) : null,
        homework: shared ? (note?.homework ?? null) : null,
        lessonNoteId: shared ? (note?.id ?? null) : null,
        noteWithheld: note !== null && !shared,
        homeworkDoneAt: note && shared ? (homeworkMarks.get(note.id) ?? null) : null,
        reviewed: row.reviews.length > 0 || reviewedTutors.has(row.tutorId),
        // The one Decimal conversion, here, once. Never `Number()`.
        sessionValue: row.package?.ratePerSession.toString() ?? null,
        // The currency a fee on this class was priced in: the package's, else
        // the tutor's, which is what the admin and tutor cancels charge a
        // package-less class in (`valueOfSession`, `valueOfOwnedSession`).
        currency: row.package?.currency ?? row.tutor.currency ?? "INR",
        packageId: row.packageId,
        cancellationFee: row.cancellationFee?.toString() ?? null,
        cancellationNote: row.cancellationNote,
        cancelledBy: cancelledBy.get(row.id) ?? null,
      };
    });

    const attendance: AttendanceRecord[] = marks
      .filter((row) => isAttendanceStatus(row.status))
      .map((row) => ({
        sessionId: row.sessionId,
        subject: row.session.subject,
        scheduledAt: row.session.scheduledAt,
        status: row.status as AttendanceStatus,
        markedAt: row.markedAt,
      }));

    const resources: StudentResource[] = links
      .filter((row) => row.resource.isActive)
      .map((row) => ({
        id: row.id,
        title: row.resource.title,
        subject: row.resource.subject,
        // A file whose asset row was deleted keeps the row and loses the URL,
        // which renders as "no longer available" rather than a dead link.
        url: row.resource.kind === "link" ? row.resource.url : (row.resource.asset?.url ?? null),
        kind: row.resource.kind,
        sessionId: row.sessionId,
      }));

    /**
     * The doubts read above, matched to the homework lines they became. These
     * are the classes it was asked about, now through the shaped rows, whose
     * `homework` is already null for a note the tutor has not shared.
     */
    const withHomework = classes.filter((row) => row.homework?.includes(DOUBT_MARK));
    const homeworkDoubts: StudentHomeworkDoubt[] = withHomework.flatMap((row) =>
      doubtsInHomework(row.homework, doubtsBySession.get(row.id) ?? []).map((doubt) => ({
        ...doubt,
        sessionId: row.id,
      })),
    );

    // `readAt`, not when the reads above finished: a class too early to be in
    // `waiting` is then short of minute five by the page's clock too, which
    // is all the page has to tell that its row was not asked about.
    return { migrated: true, now: readAt.getTime(), classes, attendance, resources, homeworkDoubts };
  } catch (error) {
    if (isMissingSchema(error)) {
      return {
        migrated: false,
        now: Date.now(),
        classes: [],
        attendance: [],
        resources: [],
        homeworkDoubts: null,
      };
    }
    throw error;
  }
}

async function loadDemos(
  studentId: string,
  reviewed: Promise<ReadonlySet<string>>,
  range: { gte: Date; lt: Date } | null = null,
): Promise<StudentClass[]> {
  try {
    const [rows, reviewedTutors] = await Promise.all([
      prisma.demoBooking.findMany({
        where: { studentId, ...scheduledFilter(range, new Date()) },
        orderBy: { scheduledAt: "desc" },
        take: 60,
        select: {
          id: true,
          subject: true,
          scheduledAt: true,
          status: true,
          notes: true,
          meetLink: true,
          tutorId: true,
          tutor: {
            select: {
              firstName: true,
              lastName: true,
              avatarUrl: true,
              // `DemoBooking.tutorId` is a `User`; a review names the `Tutor`.
              tutorProfile: { select: { id: true, slug: true } },
            },
          },
          teachingSessions: { take: 1, select: { id: true } },
        },
      }),
      reviewed,
    ]);

    // A demo names the tutor's login, whose picture is their Google photo; the
    // profile photo wins, as it does in Messages and on every other class row.
    const photos = await tutorPhotos(rows.map((row) => row.tutorId));

    return rows.map((row) => ({
      id: row.id,
      kind: "demo" as const,
      // A converted demo joins through the class it became.
      studioSessionId: row.teachingSessions[0]?.id ?? null,
      subject: row.subject,
      tutorName:
        [row.tutor.firstName, row.tutor.lastName].filter(Boolean).join(" ") || "Your tutor",
      tutorPhotoUrl: photos.get(row.tutorId) ?? row.tutor.avatarUrl,
      tutorSlug: row.tutor.tutorProfile?.slug ?? null,
      scheduledAt: row.scheduledAt,
      // `DemoBooking` has no duration column. A demo is a 60-minute class in
      // this business and the whole app already assumes it — `DEFAULT_CLASS_MINS`
      // in the component set is the same 60.
      durationMinutes: 60,
      status: row.status,
      mode: "online",
      meetLink: row.meetLink,
      startedAt: null,
      tutorJoinedAt: null,
      hasStudioRoom: false,
      attendance: null,
      topicsCovered: null,
      homework: null,
      lessonNoteId: null,
      noteWithheld: false,
      homeworkDoneAt: null,
      reviewed: row.tutor.tutorProfile ? reviewedTutors.has(row.tutor.tutorProfile.id) : false,
      sessionValue: DEMO_SESSION_VALUE,
      currency: "INR",
      packageId: null,
      cancellationFee: null,
      cancellationNote: null,
    }));
  } catch (error) {
    if (isMissingSchema(error)) return [];
    throw error;
  }
}

/**
 * @param studentId  whose classes these are — the SUBJECT, which is not always
 *                   the viewer. A parent opens a child's with `?child=`, and the
 *                   page asks `childView` before calling this: every query
 *                   below is keyed to this id and nothing else, so the family
 *                   rules have to have answered before it is passed in.
 */
export async function loadStudentClasses(
  studentId: string,
  /** `YYYY-MM` from `?month=`; anything else is the default view. */
  month: string | null = null,
): Promise<StudentClasses> {
  if (!studentId) return { ...EMPTY, now: Date.now() };
  const range = monthWindow(month);

  // Read once and awaited by both halves, which each need it for their own rows.
  const reviewed = reviewedTutorIds(studentId);
  const [phase8, demos] = await Promise.all([
    loadPhase8(studentId, reviewed, range),
    loadDemos(studentId, reviewed, range),
  ]);

  /**
   * The dedupe, keyed on the session's own `bookingId`.
   *
   * Not on "same tutor, same time": a reschedule can legitimately put two
   * rows an hour apart and a fuzzy key would swallow one of them.
   */
  const sessionIds = new Set(phase8.classes.map((row) => row.id));
  const classes = [
    ...phase8.classes,
    ...demos.filter((row) => !(row.studioSessionId && sessionIds.has(row.studioSessionId))),
  ].sort((a, b) => b.scheduledAt.getTime() - a.scheduledAt.getTime());

  return {
    migrated: phase8.migrated,
    now: phase8.now,
    classes,
    attendance: phase8.attendance,
    resources: phase8.resources,
    homeworkDoubts: phase8.homeworkDoubts,
  };
}
