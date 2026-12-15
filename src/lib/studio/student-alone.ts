import "server-only";

import { prisma } from "@/lib/db";

import { PRESENCE_LEFT } from "./presence";
import { lastSeenByRoom } from "./presence-store";
import { isStudioNotMigrated } from "./provision";

/**
 * "The student is alone in the classroom": the tutor was in the class, left,
 * and has not come back, while the student is still sitting in it.
 *
 * The other half of `absent-tutor.ts`, which covers a tutor who never arrived.
 * This covers one who walked out, or whose laptop died, mid-lesson — a family
 * waiting in an empty room that nobody else knows about. Once the LiveKit
 * webhook is configured, a closed tab counts from its real time and the tutor
 * is back only when they are connected again (`lastSeenByRoom`): opening the
 * class page clears the seat's `leftAt`, and puts nobody in the room. Before
 * that, leaving is only a pressed Leave.
 *
 * One `WorkItem` per departure: a tutor who leaves, comes back and leaves
 * again raises a second, but a tick re-running while they are still gone does
 * not. Bounded, idempotent, and one bad row does not stop the rest. Called
 * from the scheduler tick beside `escalateAbsentTutors`.
 *
 * Rooms already raised stay in the list while the child is still waiting, and so
 * do students lingering after the end, so a whole page can be either. The sweep
 * reads on past them: they must never hide the next child left alone.
 */

/** A reload is seconds and a dropped line a minute or two; five is a tutor who is gone. */
export const ALONE_AFTER_MINUTES = 5;
export const STUDENT_ALONE_TITLE = "Student alone in the classroom";

/** Rooms read at a time. A tick stops reading once it has this many to raise. */
const SWEEP_LIMIT = 50;
/** Bounds the query; the class's own end decides. Longer than any class. */
const LOOKBACK_MS = 6 * 60 * 60_000;

export async function sweepStudentAlone(now: Date = new Date()): Promise<number> {
  const gone = new Date(now.getTime() - ALONE_AFTER_MINUTES * 60_000);

  let rooms: {
    id: string;
    sessionId: string;
    session: { subject: string; scheduledAt: Date; durationMinutes: number };
    participants: { userId: string; joinedAt: Date | null; leftAt: Date | null }[];
  }[];
  let tutorSeen: Map<string, Date>;
  const unraised: ((typeof rooms)[number] & { tutorLeftAt: Date })[] = [];
  let after = "";

  do {
    try {
      rooms = await prisma.studioRoom.findMany({
        where: {
          id: { gt: after },
          status: { in: ["open", "live"] },
          session: { status: "scheduled", scheduledAt: { lte: now, gte: new Date(now.getTime() - LOOKBACK_MS) } },
          // The student is sitting in the room…
          participants: { some: { role: "student", invisible: false, removed: false, joinedAt: { not: null }, leftAt: null } },
          // …and somebody left it at least five minutes ago: the tutor by their
          // seat, or anybody by LiveKit. Whether it was the tutor, and whether
          // they are back, is for the rows below to say.
          OR: [
            { participants: { some: { role: "tutor", joinedAt: { not: null }, leftAt: { lte: gone } } } },
            { events: { some: { kind: PRESENCE_LEFT, at: { lte: gone } } } },
          ],
        },
        orderBy: { id: "asc" },
        take: SWEEP_LIMIT,
        select: {
          id: true,
          sessionId: true,
          session: { select: { subject: true, scheduledAt: true, durationMinutes: true } },
          participants: { where: { role: "tutor" }, select: { userId: true, joinedAt: true, leftAt: true } },
        },
      });
      tutorSeen = await lastSeenByRoom(rooms, now);
    } catch (error) {
      if (isStudioNotMigrated(error)) return 0;
      throw error;
    }

    const alone = rooms.flatMap((room) => {
      // A Leave on the seat still counts if LiveKit's rows for that tutor were
      // lost. With neither they were never here, which is `absent-tutor.ts`'s.
      const tutorLeftAt = tutorSeen.get(room.id) ?? room.participants.find((seat) => seat.leftAt)?.leftAt;
      if (!tutorLeftAt || tutorLeftAt > gone) return [];
      // After the scheduled end a student lingering on their own is the class
      // being over, not a tutor walking out of it.
      const over = now.getTime() >= room.session.scheduledAt.getTime() + room.session.durationMinutes * 60_000;
      return over ? [] : [{ ...room, tutorLeftAt }];
    });

    const raised = await prisma.workItem.findMany({
      where: {
        type: "problem",
        subjectType: "TeachingSession",
        subjectId: { in: alone.map((room) => room.sessionId) },
        title: { startsWith: STUDENT_ALONE_TITLE },
      },
      select: { subjectId: true, createdAt: true },
    });
    unraised.push(
      ...alone.filter(
        // Not one already raised for this departure.
        (room) => !raised.some((row) => row.subjectId === room.sessionId && row.createdAt >= room.tutorLeftAt),
      ),
    );

    // A short page is the end of the list.
    after = rooms.length < SWEEP_LIMIT ? "" : rooms[rooms.length - 1].id;
  } while (after && unraised.length < SWEEP_LIMIT);

  let count = 0;
  for (const room of unraised) {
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
