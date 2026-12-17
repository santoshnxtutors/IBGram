import "server-only";

import { prisma } from "@/lib/db";
import { isAttendanceStatus } from "@/lib/sessions/attendance";
import { inZone } from "@/lib/sessions/timezone";
import { doubtsForSession, type PinnedDoubt } from "@/lib/studio/doubts";
import { isTagged, lessonPagesFromEvents, tagLabel, type Paper } from "@/lib/studio/pages";
import { buildRecap, type RecapSection } from "@/lib/studio/recap";
import { isMissingSchema } from "@/lib/student/payments";

/**
 * "What we covered" — one class, as the record that stands in for a
 * recording.
 *
 * §5.7.8 decided the Studio does not record and named what is kept instead:
 * the board, the topics, the homework and the pinned doubts. Every one of
 * those was being written — the board every thirty seconds — and the board
 * half was read back by nobody once the class ended. This is that reader.
 *
 * ## One loader, two doors
 *
 * The student opens it from Classes and the tutor from Lesson notes, through
 * a route in each dashboard. `as` decides the `where`: a student's own class
 * or a tutor's own class, so anybody else's is *not found* rather than found
 * and refused — the same shape as the schedule actions.
 *
 * ## Assembled, not re-derived
 *
 * Topics, homework and attendance go through `buildRecap`, the template the
 * tutor's in-room recap is built from, so the two can never describe one
 * lesson in different words. The board and the doubts are rendered by the
 * page instead of as recap lines, because each one carries a board to open.
 *
 * `LessonNote.privateNote` is never selected, for the reason
 * `classes-loader.ts` gives, and the student sees the shared half only once
 * the tutor has shared it — the same gate as their homework list.
 */

export type ClassRecordViewer = "student" | "tutor";

/** One saved board, by reference, its number in the rail, its name and its paper where known. The elements load when somebody opens it. */
export type BoardStillRef = { id: string; at: Date; page?: number; name?: string; paper?: Paper };

export type ClassRecord =
  | { state: "not-found" }
  | { state: "not-migrated" }
  | {
      state: "ok";
      sessionId: string;
      subject: string;
      tutorName: string;
      studentName: string;
      scheduledAt: Date;
      status: string;
      /** The recap's topics, homework and attendance, in its order and its words. */
      sections: RecapSection[];
      /** A note exists that the student may not read yet. Always false for the tutor. */
      noteWithheld: boolean;
      /**
       * False when the Studio tables are absent. The board and the doubts are
       * then unknown, and the page must not say "no questions were pinned"
       * about a class whose questions it cannot see.
       */
      studioMigrated: boolean;
      boards: BoardStillRef[];
      doubts: PinnedDoubt[];
      /**
       * The recap the tutor edited and kept in the room (`saveRecapAction`),
       * newest. Behind the same share gate as the note for a student, because
       * it carries the same topics and homework.
       */
      editedRecap: { body: string; at: Date } | null;
    };

const NOT_FOUND: ClassRecord = { state: "not-found" };

type Person = { firstName: string | null; lastName: string | null; username: string | null } | null;

const nameOf = (person: Person, fallback: string): string =>
  [person?.firstName, person?.lastName].filter(Boolean).join(" ") || person?.username || fallback;

/**
 * Which saved boards to show for a class from before December 2026, when a
 * still did not say which page it was of (a `page.still` event does now): the
 * last still before each new page was added, and the last still of the class.
 *
 * Adding a page opens it, so the still just before a `page.add` is the page
 * being left, as it was left. The last still is the board as the lesson ended.
 * Both inputs arrive oldest first.
 */
export function boardStills(
  snapshots: readonly BoardStillRef[],
  pageAdds: readonly Date[],
): BoardStillRef[] {
  const picked = new Map<string, BoardStillRef>();
  let next = 0;
  let latest: BoardStillRef | null = null;

  for (const added of pageAdds) {
    while (next < snapshots.length && snapshots[next]!.at.getTime() <= added.getTime()) {
      latest = snapshots[next]!;
      next += 1;
    }
    // Two pages added with no drawing between them name the same still once.
    if (latest) picked.set(latest.id, latest);
  }

  const last = snapshots[snapshots.length - 1];
  if (last) picked.set(last.id, last);
  return [...picked.values()];
}

function readSession(sessionId: string, viewerId: string, as: ClassRecordViewer) {
  return prisma.teachingSession.findFirst({
    where:
      as === "student"
        ? { id: sessionId, studentId: viewerId }
        : { id: sessionId, tutor: { userId: viewerId } },
    select: {
      id: true,
      subject: true,
      scheduledAt: true,
      status: true,
      tutor: {
        select: {
          displayName: true,
          // The zone the tutor picked the due date in (`tutorScope` reads it the same way).
          availability: { where: { isActive: true }, orderBy: { createdAt: "asc" }, take: 1, select: { timezone: true } },
        },
      },
      student: { select: { firstName: true, lastName: true, username: true } },
      lessonNotes: {
        orderBy: { updatedAt: "desc" },
        take: 1,
        select: {
          topicsCovered: true,
          homework: true,
          sharedWithParent: true,
          homeworkRows: { orderBy: { createdAt: "asc" }, take: 1, select: { dueAt: true } },
        },
      },
      attendance: {
        select: {
          status: true,
          user: { select: { firstName: true, lastName: true, username: true } },
        },
      },
    },
  });
}

export async function loadClassRecord(
  sessionId: string,
  viewerId: string,
  as: ClassRecordViewer,
): Promise<ClassRecord> {
  if (!sessionId || !viewerId) return NOT_FOUND;

  let session: Awaited<ReturnType<typeof readSession>>;
  try {
    session = await readSession(sessionId, viewerId, as);
  } catch (error) {
    if (isMissingSchema(error)) return { state: "not-migrated" };
    throw error;
  }
  if (!session) return NOT_FOUND;

  const note = session.lessonNotes[0] ?? null;
  const readable = as === "tutor" || note?.sharedWithParent === true;
  const due = note?.homeworkRows[0]?.dueAt ?? null;

  /**
   * The Studio half, guarded on its own: a database without it still has the
   * note and the attendance, and losing those to a missing `StudioRoom` would
   * hide the part of the record that does exist.
   */
  let studioMigrated = true;
  let boards: BoardStillRef[] = [];
  let doubts: PinnedDoubt[] = [];
  let editedRecap: { body: string; at: Date } | null = null;
  let pages: ReturnType<typeof lessonPagesFromEvents> = [];
  try {
    const room = await prisma.studioRoom.findUnique({
      where: { sessionId: session.id },
      select: { id: true },
    });
    if (room) {
      const [snapshots, pageRows, pinned, recapRow] = await Promise.all([
        // Ids and times only. The payload is the whole board, and it is
        // fetched per still, when somebody opens one.
        prisma.studioEvent.findMany({
          where: { roomId: room.id, kind: "board.snapshot" },
          orderBy: { at: "asc" },
          select: { id: true, at: true },
          take: 2_000,
        }),
        prisma.studioEvent.findMany({
          where: { roomId: room.id, kind: { in: ["page.add", "page.tag", "page.still", "page.paper"] } },
          orderBy: { at: "asc" },
          select: { at: true, kind: true, payload: true },
          take: 1_000,
        }),
        doubtsForSession(session.id),
        readable
          ? prisma.studioEvent.findMany({
              where: { roomId: room.id, kind: "recap.saved" },
              orderBy: { at: "desc" },
              select: { payload: true, at: true },
              take: 1,
            })
          : [],
      ]);
      pages = lessonPagesFromEvents(pageRows);
      const savedAt = new Map(snapshots.map((still) => [still.id, still.at]));
      const ofAPage = new Set(pageRows.map((row) => (row.payload as { stillId?: unknown } | null)?.stillId));
      boards = [
        ...boardStills(
          snapshots.filter((still) => !ofAPage.has(still.id)),
          pageRows.filter((row) => row.kind === "page.add").map((row) => row.at),
        ),
        // Each page as it was last left. An erased board's rows are gone, so it is not listed.
        ...pages.flatMap(({ still, paper, name }, index) => {
          const at = still && savedAt.get(still);
          return at ? [{ id: still, at, page: index + 1, ...(name ? { name } : {}), ...(paper ? { paper } : {}) }] : [];
        }),
      ];
      doubts = pinned;
      const latest = recapRow[0];
      const saved = (latest?.payload as { body?: unknown } | null | undefined)?.body;
      if (latest && typeof saved === "string" && saved.trim()) {
        editedRecap = { body: saved.trim().slice(0, 20_000), at: latest.at };
      }
    }
  } catch (error) {
    if (!isMissingSchema(error)) throw error;
    studioMigrated = false;
  }

  const recap = buildRecap({
    studentName: nameOf(session.student, "Student"),
    subject: session.subject,
    // Only `sections` is rendered. The headline's date belongs to the
    // viewer's zone, which this server render does not know.
    date: session.scheduledAt.toISOString().slice(0, 10),
    topicsCovered: readable ? (note?.topicsCovered ?? null) : null,
    homework: readable ? (note?.homework ?? null) : null,
    // Kept on the tracked Homework row, stored as 23:59 where the tutor is: a
    // UTC date would be the next day for a tutor west of UTC.
    homeworkDue: readable && note?.homework && due ? inZone(due, session.tutor.availability[0]?.timezone).date : null,
    // What the tutor tagged each board page with — the syllabus points taught.
    boardPages: pages.map((page, index) => ({ label: `Page ${index + 1}`, syllabusPoint: tagLabel(page.tag) || null })),
    doubts: [],
    attendance: session.attendance.map((mark) => ({
      name: nameOf(mark.user, "Student"),
      status: isAttendanceStatus(mark.status) ? mark.status : null,
    })),
  });

  return {
    state: "ok",
    sessionId: session.id,
    subject: session.subject,
    tutorName: session.tutor.displayName,
    studentName: nameOf(session.student, "Student"),
    scheduledAt: session.scheduledAt,
    status: session.status,
    sections: recap.sections.filter(
      (section) =>
        section.key === "topics" ||
        section.key === "homework" ||
        section.key === "attendance" ||
        // Only when something was tagged: "Page 1, Page 2" alone says nothing
        // the board stills below do not already show.
        (section.key === "board" && pages.some((page) => isTagged(page.tag))),
    ),
    noteWithheld: note !== null && !readable,
    studioMigrated,
    boards,
    doubts,
    editedRecap,
  };
}
