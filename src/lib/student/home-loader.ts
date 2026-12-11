import "server-only";

import { tutorPhotos } from "@/lib/chat/shape";
import { prisma } from "@/lib/db";
import { HOMEWORK_DONE, HOMEWORK_UNDONE, latestHomeworkMark } from "@/lib/student/classes-loader";
import { actorNamesFor } from "@/lib/student/notification-actors";
import { isMissingSchema } from "@/lib/student/payments";
import { attainmentBands, type AttainmentBand } from "@/lib/student/week";

/**
 * What student Home reads from the database (studentplan.md Phase S1, §4.4).
 *
 * The shape and every rule here is `src/lib/student/payments.ts`: one
 * `Promise.all` per round trip, a P2021/P2022 guard matched on the CODE, and
 * a degraded result rather than a 500. Two things are deliberately different,
 * and both are because Home reads four tables from four different migrations
 * instead of three from one:
 *
 *   1. **Each source degrades on its own.** `notifications`, `classes`,
 *      `attendance` and `packages` are each `null` when their table is not
 *      migrated and `[]` when it is migrated and empty — two states that must
 *      not collapse, because "we have not switched this on" and "you have
 *      missed no classes" are different sentences and a parent reads them
 *      differently. A single flag would also take the notification bell dark
 *      because the attendance table was missing, which is a lie about a table
 *      that is right there.
 *   2. **`migrated` is the whole-page floor.** False only when NONE of the
 *      four exists — the "this environment has not run the dashboard
 *      migrations" case, where the page says so once instead of four times.
 *
 * ## No money crosses this boundary
 *
 * `TuitionPackage.ratePerSession` is a `Decimal` and is deliberately NOT
 * selected: Home shows how many sessions are left, never what they cost.
 * Payments is the page that renders money, and it converts with `.toString()`
 * exactly once in its own loader. Nothing here needs a rupee figure, so
 * nothing here can get one wrong.
 *
 * ## No clock, no zone
 *
 * `now` is a parameter so the window below is testable, and NOTHING here
 * formats a date. Every row leaves as a UTC ISO string and is bucketed into
 * days by `weekStrip`/`groupNotifications` in the viewer's own zone, on the
 * client, where the zone is actually known. The schema has no column for a
 * student's timezone (see the report), so the server cannot do it correctly
 * and does not try.
 */

/** The minimum of a `Notification` row Home reads, as strings. */
export type HomeNotification = {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  href: string | null;
  priority: string;
  subjectType: string | null;
  subjectId: string | null;
  /** ISO 8601, or null when it has not been read. */
  readAt: string | null;
  /** ISO 8601. */
  createdAt: string;
  /** `Notification.actorName` (phase14): who caused it, when a person did. */
  actor?: string | null;
};

/** The minimum of a `TeachingSession` row Home reads. */
export type HomeClass = {
  id: string;
  /**
   * The demo this class grew out of, when it did.
   *
   * Home merges these rows with the student's `DemoBooking`s — until admin
   * Phase 8 is everywhere, most students' classes are still demos — and a
   * converted demo exists in both sets. This is what lets the page drop the
   * duplicate instead of showing the same lesson twice on the same day.
   */
  bookingId: string | null;
  subject: string;
  /** ISO 8601, UTC. */
  scheduledAt: string;
  durationMinutes: number;
  /** "online" | "in-person" */
  mode: string;
  /** "scheduled" | "completed" | "cancelled" | "no_show" | "rescheduled" */
  status: string;
  meetLink: string | null;
  /**
   * Where Join goes, worked out here rather than read raw off `meetLink`.
   *
   * A Studio class has no Meet link — the room is IBGram's own — so a card
   * that only ever looked at `meetLink` showed no Join button for every class
   * booked into the Studio. Null means there is genuinely nowhere to join,
   * and the card then shows no button: a Join that leads nowhere is worse
   * than none.
   */
  joinUrl: string | null;
  tutorName: string | null;
  tutorPhotoUrl: string | null;
  /**
   * Whether this student has reviewed it — the one fact the "Rate your
   * class" row needs. Required, because a guess here is the bug it replaces:
   * the row used to be built from demo bookings, which carry no review, so it
   * could never clear.
   */
  reviewed: boolean;
};

/**
 * One piece of open homework (W1), for "Needs you" and the week strip.
 *
 * Open by Classes' own rules: a tracked `Homework` row on a lesson note the
 * family can see, not handed in, and not marked done (the latest
 * `homework.done`/`homework.undone` event on its note). The words are the
 * note's, as Classes shows them.
 */
export type HomeHomework = {
  id: string;
  subject: string;
  /** The first line of what the tutor set, cut to a row's length. */
  title: string;
  /** ISO 8601, or null for no deadline. */
  dueAt: string | null;
};

/** Exactly what `sessionsRemaining()` reads, and nothing else. */
export type HomePackage = { sessionsTotal: number; sessionsUsed: number; status: string };

/** Exactly what `attendanceRate()` reads, and nothing else. */
export type HomeAttendance = { status: string };

/**
 * A band per subject, where one can honestly be drawn.
 *
 * Computed HERE rather than on the client, because it needs two tables the
 * client has no business loading — and because `attainmentBands()` decides
 * which subjects to OMIT, which is the part that must not be re-implemented
 * anywhere else.
 */
export type HomeAttainment = AttainmentBand;

export type StudentHomeData = {
  /**
   * The server's clock when this was read, ms.
   *
   * Returned rather than taken from `Date.now()` in the page, for two
   * reasons: the page is a React component and `react-hooks/purity` refuses an
   * impure call during render, and the client needs the same instant the
   * window below was read with so that SSR and hydration agree about "now".
   */
  now: number;
  /** False only when none of the four tables exists on this environment. */
  migrated: boolean;
  /** null = `Notification` is not migrated. */
  notifications: HomeNotification[] | null;
  /** True when the 50-row ceiling was hit, so the bell can say so. */
  notificationsTruncated: boolean;
  /** null = `TeachingSession` is not migrated. */
  classes: HomeClass[] | null;
  /** null = `Attendance` is not migrated. */
  attendance: HomeAttendance[] | null;
  /** null = `TuitionPackage` is not migrated. */
  packages: HomePackage[] | null;
  /**
   * `null` when the lesson-note or syllabus table is not migrated; `[]` when
   * they are and no subject has enough rated notes to say anything yet.
   *
   * The distinction matters on this row more than anywhere else on the page: a
   * missing table means "we cannot tell you", and an empty array means "your
   * tutor has not graded three lessons in any one subject". A parent reads
   * those differently, and the second one is actionable.
   */
  attainment: HomeAttainment[] | null;
  /**
   * Issued, unpaid invoices. `null` when `Invoice` is not migrated.
   *
   * "Outstanding" means `status === "issued"` — the SAME rule the Payments
   * page counts with (payments.ts). Two definitions of "you owe money" on two
   * pages of one dashboard is how a parent is told to pay on Home and then
   * shown nothing owed when they click through.
   */
  outstandingInvoices: number | null;
  /**
   * Each booked tutor's profile photo, keyed by their login (user id).
   *
   * A booking carries the tutor's ACCOUNT picture, which Google sign-in
   * rewrites on every login; the photo they chose for students is on their
   * tutor profile. The profile photo wins, as it already does in Messages,
   * so one tutor never shows two different faces on two pages.
   */
  tutorPhotos: Record<string, string>;
  /** Open homework, due soonest first, at most five. `null` when `Homework` is not migrated. */
  homework: HomeHomework[] | null;
};

const EMPTY: Omit<StudentHomeData, "now"> = {
  tutorPhotos: {},
  homework: null,
  attainment: null,
  outstandingInvoices: null,
  migrated: false,
  notifications: null,
  notificationsTruncated: false,
  classes: null,
  attendance: null,
  packages: null,
};

const DAY_MS = 86_400_000;

/**
 * Ceilings. §8: "no unbounded query" — Home is the page that must be
 * interactive in 1.5s on a mid-range Android.
 *
 * ponytail: fixed windows, no pagination. The bell says when it truncated;
 * Messages (S4) is where a full notification list belongs, and the attendance
 * rate is over the most recent 200 marks rather than a lifetime — about two
 * years of twice-weekly classes. Paginate when a real account exceeds either.
 */
const NOTIFICATION_TAKE = 50;
const CLASS_TAKE = 100;
const ATTENDANCE_TAKE = 200;
const PACKAGE_TAKE = 20;
/** Read wider than the five shown, so rows marked done or doubled up per class can drop out. */
const HOMEWORK_TAKE = 30;
const HOMEWORK_SHOWN = 5;

/**
 * Lesson notes read for the attainment band.
 *
 * 300 is roughly two years of weekly lessons across four subjects. The band is
 * a rolling read of how a student is doing, and a note from three years ago
 * says nothing about that — so a ceiling here is a feature, not just a guard
 * against an unbounded scan.
 */
const NOTE_TAKE = 300;

/**
 * How much of the timetable to read around `now`.
 *
 * The strip is seven CIVIL days starting today in the viewer's zone, and the
 * server does not know that zone. Zone offsets run from UTC-12 to UTC+14, so
 * "the start of today" can be up to 24h behind `now` and the end of day seven
 * up to 24h past `now + 7d`. Two days back and nine forward covers every zone
 * on earth with a day of slack at each end; narrowing it to exactly seven
 * would silently drop the first or last column for anybody outside the
 * server's own offset.
 */
const WINDOW_BACK_MS = 2 * DAY_MS;
const WINDOW_FORWARD_MS = 9 * DAY_MS;

/**
 * Runs one query, returning null when its table or column does not exist.
 *
 * The guard is `isMissingSchema` from `payments.ts` — the same function, not a
 * second copy of it, because "which Prisma codes mean a missing table" is
 * exactly the kind of rule that drifts when it is written twice. Every other
 * error is rethrown and 500s the page, which is correct: a database that is
 * merely DOWN must not render as a student with no classes.
 */
async function optional<T>(run: () => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch (error) {
    if (isMissingSchema(error)) return null;
    throw error;
  }
}

export async function loadStudentHome(
  studentId: string,
  now: number = Date.now(),
): Promise<StudentHomeData> {
  if (!studentId) return { ...EMPTY, now };

  const from = new Date(now - WINDOW_BACK_MS);
  const to = new Date(now + WINDOW_FORWARD_MS);

  const [
    notifications,
    classes,
    attendance,
    packages,
    notes,
    outstandingInvoices,
    myReviews,
    bookedTutors,
    homeworkRows,
    homeworkMarks,
  ] = await Promise.all([
    /**
     * The newest 50, not "unread first".
     *
     * `@@index([userId, readAt, createdAt])` exists on `Notification`, so an
     * unread-first sort is cheap — but it scrambles the day grouping the bell
     * is built on, and a bell whose rows are not in time order reads as
     * broken. Newest-first with a ceiling, and the panel says when it hit it.
     */
    optional(() =>
      prisma.notification.findMany({
        where: { userId: studentId },
        orderBy: { createdAt: "desc" },
        take: NOTIFICATION_TAKE,
        select: {
          id: true,
          kind: true,
          title: true,
          body: true,
          href: true,
          priority: true,
          subjectType: true,
          subjectId: true,
          readAt: true,
          createdAt: true,
        },
      }),
    ),
    // Window + `@@index([studentId, scheduledAt])`: this is an index scan, not
    // a lifetime of classes filtered in memory.
    optional(() =>
      prisma.teachingSession.findMany({
        where: { studentId, scheduledAt: { gte: from, lte: to } },
        orderBy: { scheduledAt: "asc" },
        take: CLASS_TAKE,
        select: {
          id: true,
          bookingId: true,
          subject: true,
          scheduledAt: true,
          durationMinutes: true,
          mode: true,
          status: true,
          meetLink: true,
          // `userId` decides the door: a tutor with a login teaches in the
          // Studio, which `join.ts` provisions on arrival.
          tutor: { select: { displayName: true, avatarUrl: true, userId: true } },
          // A review attached to this class by `sessionId`.
          reviews: { take: 1, select: { id: true } },
          // Its Studio room, if one was opened — which is what makes a class
          // with no Meet link joinable.
          studioRoom: { select: { id: true } },
          tutorId: true,
        },
      }),
    ),
    /**
     * The student's OWN marks.
     *
     * `role: "student"` is not decoration: `Attendance` holds a row per person
     * per session, so without it a student's rate would be computed partly
     * from whether their TUTOR turned up. Those rows exist for the same
     * sessions and they are mostly "present", which would quietly inflate
     * every figure on this page.
     */
    optional(() =>
      prisma.attendance.findMany({
        where: { userId: studentId, role: "student" },
        orderBy: { markedAt: "desc" },
        take: ATTENDANCE_TAKE,
        select: { status: true },
      }),
    ),
    // Every status, not just `active`: `sessionsRemaining()` does that filter
    // itself, and it is the function that knows why (an expired package with
    // three sessions on it entitles nobody to three classes).
    optional(() =>
      prisma.tuitionPackage.findMany({
        where: { studentId },
        orderBy: { createdAt: "desc" },
        take: PACKAGE_TAKE,
        select: { sessionsTotal: true, sessionsUsed: true, status: true },
      }),
    ),
    /**
     * The tutor's graded notes, for the attainment band.
     *
     * Filtered through the SESSION, because `LessonNote` has no `studentId` —
     * it belongs to a session, and the session is what knows whose lesson it
     * was. The subject comes from there too.
     *
     * `sharedWithParent` is deliberately NOT a filter. That flag governs the
     * tutor's written note, which the family reads as prose; the 1-5 rating is
     * the student's own attainment in their own subject, and withholding a
     * student's grade from the student is not a privacy control. The private
     * half of the note (`privateNote`) is never selected here at all.
     */
    optional(() =>
      prisma.lessonNote.findMany({
        where: { session: { studentId } },
        orderBy: { createdAt: "desc" },
        take: NOTE_TAKE,
        select: {
          topicsCovered: true,
          studentRating: true,
          session: { select: { subject: true } },
        },
      }),
    ),
    // A count, not rows: Home only says "an invoice is waiting". The amount
    // is the Payments page's job, and keeping money off this loader is a rule
    // stated at the top of the file.
    optional(() => prisma.invoice.count({ where: { studentId, status: "issued" } })),
    /**
     * Tutors this student has reviewed at all.
     *
     * A review left from the tutor's public page carries the author but no
     * class, so matching on `sessionId` alone would miss every one of them.
     * One review of a tutor counts for their classes: the prompt is asking the
     * student to rate the tutor, and asking again after every lesson is how a
     * prompt becomes noise that is ignored.
     */
    optional(() => prisma.tutorReview.findMany({ where: { authorUserId: studentId }, select: { tutorId: true } })),
    /** The tutors this student has booked: `tutorPhotos` below needs their logins. */
    optional(() =>
      prisma.demoBooking.findMany({ where: { studentId }, distinct: ["tutorId"], select: { tutorId: true } }),
    ),
    /**
     * W1: homework still open, by Classes' rules — on a shared note that has
     * words, and nothing handed in. `@@index([studentId, dueAt])` serves it.
     */
    optional(() =>
      prisma.homework.findMany({
        where: {
          studentId,
          lessonNote: { sharedWithParent: true, homework: { not: null } },
          submissions: { none: { studentId } },
        },
        orderBy: [{ dueAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
        take: HOMEWORK_TAKE,
        select: {
          id: true,
          sessionId: true,
          lessonNoteId: true,
          dueAt: true,
          createdAt: true,
          session: { select: { subject: true } },
          lessonNote: { select: { homework: true } },
        },
      }),
    ),
    // The student's own done/undone ticks, the same read Classes makes.
    optional(() =>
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
    ),
  ]);

  /**
   * The syllabus for the subjects this student actually has notes in.
   *
   * A second round trip rather than a join, and only when there is something
   * to measure: loading 506 topics to discover a student has no graded notes
   * is 506 rows of nothing. Keyed on the normalised subject name, which is how
   * `attainmentBands()` matches — `TeachingSession.subject` is free text a
   * tutor typed, so there is no id to join on.
   */
  const subjectSlugs = [
    ...new Set(
      (notes ?? [])
        .map((note) => normaliseSubject(note.session?.subject ?? ""))
        .filter((slug) => slug.length > 0),
    ),
  ];

  // The second round trip. The syllabus needs the notes, the actor names need
  // the notification ids and the photos need the booked tutors' logins: each
  // only from the reads above, never from one another, so the three run
  // together instead of one after the other.
  const [topicRows, actors, photos] = await Promise.all([
    notes === null || subjectSlugs.length === 0
      ? null
      : optional(() =>
          prisma.syllabusTopic.findMany({
            where: { subjectSlug: { in: subjectSlugs }, active: true },
            orderBy: { position: "asc" },
            select: { subjectName: true, topic: true },
          }),
        ),
    notifications ? actorNamesFor(notifications.map((row) => row.id)) : new Map<string, string>(),
    bookedTutors?.length ? tutorPhotos(bookedTutors.map((row) => row.tutorId)) : null,
  ]);
  // Null only when the notes table is missing; [] when there was nothing to
  // look up or the syllabus table is missing.
  const topics = notes === null ? null : (topicRows ?? []);

  const reviewedTutors = new Set((myReviews ?? []).map((review) => review.tutorId));

  return {
    now,
    migrated:
      notifications !== null || classes !== null || attendance !== null || packages !== null,
    notifications:
      notifications?.map((row) => ({
        actor: actors.get(row.id) ?? null,
        id: row.id,
        kind: row.kind,
        title: row.title,
        body: row.body,
        href: row.href,
        priority: row.priority,
        subjectType: row.subjectType,
        subjectId: row.subjectId,
        readAt: row.readAt ? row.readAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
      })) ?? null,
    notificationsTruncated: (notifications?.length ?? 0) >= NOTIFICATION_TAKE,
    classes:
      classes?.map((row) => ({
        id: row.id,
        bookingId: row.bookingId,
        subject: row.subject,
        scheduledAt: row.scheduledAt.toISOString(),
        durationMinutes: row.durationMinutes,
        mode: row.mode,
        status: row.status,
        meetLink: row.meetLink,
        tutorName: row.tutor?.displayName ?? null,
        tutorPhotoUrl: row.tutor?.avatarUrl ?? null,
        // The same rule as `classes-loader.ts`: the Studio whenever the tutor
        // can be in it — the waiting room handles a tutor who is late — and the
        // external link only for a tutor with no login.
        joinUrl:
          row.tutor?.userId && row.status === "scheduled" && row.mode === "online"
            ? `/studio/${row.id}/`
            : row.meetLink,
        reviewed: row.reviews.length > 0 || reviewedTutors.has(row.tutorId),
      })) ?? null,
    attendance: attendance?.map((row) => ({ status: row.status })) ?? null,
    packages:
      packages?.map((row) => ({
        sessionsTotal: row.sessionsTotal,
        sessionsUsed: row.sessionsUsed,
        status: row.status,
      })) ?? null,
    /**
     * Null only when a table is genuinely absent. With both tables present
     * this is `attainmentBands()`'s own answer, including its decision to omit
     * a subject that has fewer than three rated notes or no syllabus — that
     * judgement lives in one place and is not second-guessed here.
     */
    outstandingInvoices,
    tutorPhotos: Object.fromEntries(photos ?? []),
    homework: homeworkRows === null ? null : openHomework(homeworkRows, latestHomeworkMark(homeworkMarks ?? [])),
    attainment:
      notes === null || topics === null
        ? null
        : attainmentBands(
            notes.map((note) => ({
              subject: note.session?.subject ?? null,
              topicsCovered: note.topicsCovered,
              studentRating: note.studentRating,
            })),
            topics.map((row) => ({ subject: row.subjectName, topic: row.topic })),
          ),
  };
}

/**
 * The homework rows Home lists, from the rows read above.
 *
 * One per class, the oldest — the row Classes shows beside a note — and none
 * whose note was last marked done. Then due soonest (no deadline last), five.
 */
function openHomework(
  rows: Array<{
    id: string;
    sessionId: string;
    lessonNoteId: string | null;
    dueAt: Date | null;
    createdAt: Date;
    session: { subject: string } | null;
    lessonNote: { homework: string | null } | null;
  }>,
  marks: Map<string, Date | null>,
): HomeHomework[] {
  const bySession = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const held = bySession.get(row.sessionId);
    if (!held || row.createdAt < held.createdAt) bySession.set(row.sessionId, row);
  }
  const due = (row: (typeof rows)[number]) => row.dueAt?.getTime() ?? Number.POSITIVE_INFINITY;
  return [...bySession.values()]
    .filter((row) => !(row.lessonNoteId && marks.get(row.lessonNoteId)))
    .map((row) => ({ row, words: row.lessonNote?.homework?.split("\n")[0]?.trim() ?? "" }))
    .filter(({ words }) => words.length > 0)
    .sort((a, b) => due(a.row) - due(b.row))
    .slice(0, HOMEWORK_SHOWN)
    .map(({ row, words }) => ({
      id: row.id,
      subject: row.session?.subject ?? "Homework",
      title: words.length > 80 ? `${words.slice(0, 79).trimEnd()}…` : words,
      dueAt: row.dueAt ? row.dueAt.toISOString() : null,
    }));
}

/**
 * Normalise a subject name to its stored slug.
 *
 * MUST match `norm()` in `week.ts` and `slugifySubject()` in the seed script.
 * If these three ever drift, notes stop matching topics, every band quietly
 * disappears, and the page shows "Not graded yet" for a student who has been
 * graded twenty times — a failure with no error anywhere to find it by.
 */
function normaliseSubject(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * The attainment bands alone, for the Classes page.
 *
 * Same queries and the same `attainmentBands()` judgement as Home, so the two
 * pages can never show a student two different bands. Null when a table is
 * absent, exactly like `StudentHome.attainment`.
 */
export async function loadAttainment(studentId: string): Promise<AttainmentBand[] | null> {
  const notes = await optional(() =>
    prisma.lessonNote.findMany({
      where: { session: { studentId } },
      orderBy: { createdAt: "desc" },
      take: NOTE_TAKE,
      select: { topicsCovered: true, studentRating: true, session: { select: { subject: true } } },
    }),
  );
  if (notes === null) return null;

  const subjectSlugs = [
    ...new Set(notes.map((note) => normaliseSubject(note.session?.subject ?? "")).filter((slug) => slug.length > 0)),
  ];
  const topics =
    subjectSlugs.length === 0
      ? []
      : await optional(() =>
          prisma.syllabusTopic.findMany({
            where: { subjectSlug: { in: subjectSlugs }, active: true },
            orderBy: { position: "asc" },
            select: { subjectName: true, topic: true },
          }),
        );
  if (topics === null) return null;

  return attainmentBands(
    notes.map((note) => ({
      subject: note.session?.subject ?? null,
      topicsCovered: note.topicsCovered,
      studentRating: note.studentRating,
    })),
    topics.map((row) => ({ subject: row.subjectName, topic: row.topic })),
  );
}
