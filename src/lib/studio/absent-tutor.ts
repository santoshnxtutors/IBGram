import "server-only";

import { prisma } from "@/lib/db";

import { isStudioNotMigrated } from "./provision";
import { tutorIsAbsent, ABSENT_AFTER_MINUTES, ABSENT_LOOKBACK_MINUTES } from "./absent-rule";

/**
 * The automatic half of "your tutor has not joined".
 *
 * The student can press Tell IBGram from the waiting room; this does it for
 * them, five minutes after the start, so a class where the student also gave up
 * still reaches the operations queue. One `WorkItem` per class, ever: a row the
 * student already raised, or one a previous tick raised, is left alone.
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
    studioRoom: { participants: { joinedAt: Date | null }[] } | null;
  }[];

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
        NOT: { studioRoom: { is: { participants: { some: { role: "tutor", joinedAt: { not: null } } } } } },
      },
      orderBy: { scheduledAt: "asc" },
      take: 50,
      select: {
        id: true,
        subject: true,
        status: true,
        mode: true,
        scheduledAt: true,
        studioRoom: { select: { participants: { where: { role: "tutor" }, select: { joinedAt: true } } } },
      },
    });
  } catch (error) {
    if (isStudioNotMigrated(error)) return 0;
    throw error;
  }

  const absent = sessions.filter((session) =>
    tutorIsAbsent(
      { ...session, tutorJoinedAt: session.studioRoom?.participants.find((p) => p.joinedAt)?.joinedAt ?? null },
      now,
    ),
  );
  if (absent.length === 0) return 0;

  const raised = await prisma.workItem.findMany({
    where: { type: "problem", subjectType: "TeachingSession", subjectId: { in: absent.map((s) => s.id) } },
    select: { subjectId: true },
  });
  const seen = new Set(raised.map((row) => row.subjectId));

  let count = 0;
  for (const session of absent) {
    if (seen.has(session.id)) continue;
    await prisma.workItem.create({
      data: {
        type: "problem",
        title: `Tutor not in the classroom — ${session.subject}`.slice(0, 200),
        notes: `Scheduled ${session.scheduledAt.toISOString()} (UTC). The tutor had not joined the IBGram classroom ${ABSENT_AFTER_MINUTES} minutes after the start. Raised automatically.`,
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
