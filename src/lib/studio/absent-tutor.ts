import "server-only";

import { prisma } from "@/lib/db";

import { isStudioNotMigrated } from "./provision";
import { lastSeenByRoom } from "./presence-store";
import { tutorIsAbsent, ABSENT_AFTER_MINUTES, ABSENT_LOOKBACK_MINUTES } from "./absent-rule";

/** Classes read at a time. A tick stops reading once it has this many to raise. */
const SWEEP_LIMIT = 50;

/**
 * The automatic half of "your tutor has not joined".
 *
 * The student can press Tell IBGram from the waiting room; this does it for
 * them, five minutes after the start, so a class where the student also gave up
 * still reaches the operations queue. One `WorkItem` per start: a problem raised
 * since then, by the student or by a previous tick, is left alone. One from
 * before it is about something else — the help desk being closed, or the day
 * the class was moved from — and a second row is better than none.
 *
 * Most classes it reads are fine, and one already raised stays in the list for
 * the rest of its hour. The sweep reads on past both: neither must ever hide the
 * next empty classroom.
 *
 * ponytail: every class of the last hour is read, a page at a time, because who
 * is in a room is folded from LiveKit's rows here and not in SQL. Move the fold
 * into the query if an hour ever holds tens of thousands.
 *
 * Called from the scheduler tick before the automation kill switch — it is an
 * operations alarm, not an automation.
 */
export async function escalateAbsentTutors(now = new Date()): Promise<number> {
  let sessions: {
    id: string;
    subject: string;
    status: string;
    mode: string;
    scheduledAt: Date;
    studioRoom: {
      id: string;
      participants: { userId: string; joinedAt: Date | null; leftAt: Date | null }[];
    } | null;
  }[];
  let tutorSeen: Map<string, Date>;
  const unraised: typeof sessions = [];
  let last: (typeof sessions)[number] | undefined;

  do {
    try {
      sessions = await prisma.teachingSession.findMany({
        where: {
          status: "scheduled",
          mode: "online",
          studentId: { not: null },
          // A tutor with no login teaches on an external link the Studio cannot
          // see, so "not in the classroom" would be true of every one of them.
          tutor: { userId: { not: null } },
          scheduledAt: {
            gte: new Date(now.getTime() - ABSENT_LOOKBACK_MINUTES * 60_000),
            lte: new Date(now.getTime() - ABSENT_AFTER_MINUTES * 60_000),
          },
          // On from the last page. Classes start together on the hour, so the id settles a tie.
          ...(last && {
            OR: [{ scheduledAt: { gt: last.scheduledAt } }, { scheduledAt: last.scheduledAt, id: { gt: last.id } }],
          }),
        },
        orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
        take: SWEEP_LIMIT,
        select: {
          id: true,
          subject: true,
          status: true,
          mode: true,
          scheduledAt: true,
          studioRoom: {
            select: {
              id: true,
              participants: { where: { role: "tutor" }, select: { userId: true, joinedAt: true, leftAt: true } },
            },
          },
        },
      });
      tutorSeen = await lastSeenByRoom(
        sessions.flatMap((session) => session.studioRoom ?? []),
        now,
      );
    } catch (error) {
      if (isStudioNotMigrated(error)) return 0;
      throw error;
    }

    const absent = sessions.filter((session) =>
      tutorIsAbsent({ ...session, tutorSeenAt: tutorSeen.get(session.studioRoom?.id ?? "") ?? null }, now),
    );
    const raised = await prisma.workItem.findMany({
      where: { type: "problem", subjectType: "TeachingSession", subjectId: { in: absent.map((s) => s.id) } },
      select: { subjectId: true, createdAt: true },
    });
    unraised.push(
      ...absent.filter(
        (session) => !raised.some((row) => row.subjectId === session.id && row.createdAt >= session.scheduledAt),
      ),
    );

    // A short page is the end of the list.
    last = sessions.length < SWEEP_LIMIT ? undefined : sessions[sessions.length - 1];
  } while (last && unraised.length < SWEEP_LIMIT);

  let count = 0;
  for (const session of unraised) {
    await prisma.workItem.create({
      data: {
        type: "problem",
        title: `Tutor not in the classroom — ${session.subject}`.slice(0, 200),
        notes: `Scheduled ${session.scheduledAt.toISOString()} (UTC). The tutor was not connected to the IBGram classroom ${ABSENT_AFTER_MINUTES} minutes after the start. Raised automatically.`,
        subjectType: "TeachingSession",
        subjectId: session.id,
        priority: 1,
        status: "open",
      },
    });
    await prisma.eventLog.create({
      data: {
        type: "session.tutor_absent_auto",
        actorType: "system",
        subjectType: "TeachingSession",
        subjectId: session.id,
        payload: { subject: session.subject, scheduledAt: session.scheduledAt.toISOString() },
      },
    });
    count++;
  }
  return count;
}
