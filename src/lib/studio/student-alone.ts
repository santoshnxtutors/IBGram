import "server-only";

import { prisma } from "@/lib/db";

import { isStudioNotMigrated } from "./provision";

/**
 * "The student is alone in the classroom": the tutor was in the class, left,
 * and has not come back, while the student is still sitting in it.
 *
 * The other half of `absent-tutor.ts`, which covers a tutor who never arrived.
 * This covers one who walked out, or whose laptop died, mid-lesson — a family
 * waiting in an empty room that nobody else knows about. The tutor's `leftAt`
 * is a closed tab's real time once the LiveKit webhook is configured
 * (`presence-store.ts`); before that it is only a pressed Leave.
 *
 * One `WorkItem` per departure: a tutor who leaves, comes back and leaves
 * again raises a second, but a tick re-running while they are still gone does
 * not. Bounded, idempotent, and one bad row does not stop the rest. Called
 * from the scheduler tick beside `escalateAbsentTutors`.
 */

/** A reload is seconds and a dropped line a minute or two; five is a tutor who is gone. */
export const ALONE_AFTER_MINUTES = 5;
export const STUDENT_ALONE_TITLE = "Student alone in the classroom";

const SWEEP_LIMIT = 50;
/** Bounds the query; the class's own end decides. Longer than any class. */
const LOOKBACK_MS = 6 * 60 * 60_000;

export async function sweepStudentAlone(now: Date = new Date()): Promise<number> {
  const gone = new Date(now.getTime() - ALONE_AFTER_MINUTES * 60_000);

  let rooms: {
    sessionId: string;
    session: { subject: string; scheduledAt: Date; durationMinutes: number };
    participants: { leftAt: Date | null }[];
  }[];
  try {
    rooms = await prisma.studioRoom.findMany({
      where: {
        status: { in: ["open", "live"] },
        session: { status: "scheduled", scheduledAt: { lte: now, gte: new Date(now.getTime() - LOOKBACK_MS) } },
        AND: [
          // The student is sitting in the room…
          { participants: { some: { role: "student", invisible: false, removed: false, joinedAt: { not: null }, leftAt: null } } },
          // …the tutor was here and left at least five minutes ago…
          { participants: { some: { role: "tutor", joinedAt: { not: null }, leftAt: { lte: gone } } } },
          // …and is not back.
          { participants: { none: { role: "tutor", joinedAt: { not: null }, leftAt: null } } },
        ],
      },
      orderBy: { openedAt: "asc" },
      take: SWEEP_LIMIT,
      select: {
        sessionId: true,
        session: { select: { subject: true, scheduledAt: true, durationMinutes: true } },
        participants: { where: { role: "tutor" }, select: { leftAt: true } },
      },
    });
  } catch (error) {
    if (isStudioNotMigrated(error)) return 0;
    throw error;
  }

  // After the scheduled end a student lingering on their own is the class
  // being over, not a tutor walking out of it.
  const alone = rooms
    .filter((room) => now.getTime() < room.session.scheduledAt.getTime() + room.session.durationMinutes * 60_000)
    .map((room) => ({
      ...room,
      tutorLeftAt: new Date(Math.max(...room.participants.map((p) => p.leftAt?.getTime() ?? 0))),
    }));
  if (alone.length === 0) return 0;

  const raised = await prisma.workItem.findMany({
    where: {
      type: "problem",
      subjectType: "TeachingSession",
      subjectId: { in: alone.map((room) => room.sessionId) },
      title: { startsWith: STUDENT_ALONE_TITLE },
    },
    select: { subjectId: true, createdAt: true },
  });

  let count = 0;
  for (const room of alone) {
    // Already raised for this departure.
    if (raised.some((row) => row.subjectId === room.sessionId && row.createdAt >= room.tutorLeftAt)) continue;
    try {
      await prisma.workItem.create({
        data: {
          type: "problem",
          title: `${STUDENT_ALONE_TITLE} — ${room.session.subject}`.slice(0, 200),
          notes:
            `Scheduled ${room.session.scheduledAt.toISOString()} (UTC). The tutor left the IBGram classroom at ` +
            `${room.tutorLeftAt.toISOString()} (UTC) and had not come back ${ALONE_AFTER_MINUTES} minutes later; ` +
            "the student is still in the room. Call the tutor, or watch the class from Teaching › Studio. Raised automatically.",
          subjectType: "TeachingSession",
          subjectId: room.sessionId,
          priority: 1,
          status: "open",
        },
      });
      await prisma.eventLog.create({
        data: {
          type: "session.student_alone_auto",
          actorType: "system",
          subjectType: "TeachingSession",
          subjectId: room.sessionId,
          payload: { subject: room.session.subject, tutorLeftAt: room.tutorLeftAt.toISOString() },
        },
      });
      count++;
    } catch (error) {
      // One class's bad row must not keep the next family waiting unseen.
      console.error("[studio] student-alone escalation failed for", room.sessionId, error);
    }
  }
  return count;
}
