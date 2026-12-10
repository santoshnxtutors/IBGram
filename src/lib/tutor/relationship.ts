import { prisma } from "@/lib/db";

/**
 * Does this tutor already teach, or have an accepted match with, this student?
 *
 * The gate on every way a tutor reaches a student first: opening a chat and
 * putting a class on the student's timetable. Signing up as a tutor is open to
 * anyone, so an approved profile alone is not a relationship with any child —
 * before this, a tutor could type any student's email, open a thread, and then
 * book a class onto their timetable from it.
 *
 * Teacherplan Decision 6: a student is the tutor's once a match is accepted.
 * Each source below is one way that happens:
 *
 *   - a `TeachingSession` or `TuitionPackage` for this tutor (ops assigned it,
 *     the family bought it, or a demo converted);
 *   - a demo the tutor accepted (`DemoBooking` confirmed, held or missed);
 *   - a `DemoRequest` assigned to this tutor that operations scheduled;
 *   - a proposal of theirs the family booked;
 *   - a PERMANENT conversation: checkout and the admin pairing open one and
 *     write no package. A plain thread is not here on purpose — a thread is
 *     exactly what an unrelated tutor could open before this gate existed.
 *
 * Two id spaces: `DemoBooking.tutorId` and `Conversation.tutorId` are User ids,
 * the rest are Tutor ids, so both are taken.
 */
export const ACCEPTED_DEMO_STATUSES = ["confirmed", "completed", "no_show"] as const;
export const ACCEPTED_REQUEST_STATUSES = ["scheduled", "completed"] as const;

export async function tutorHasStudent(
  tutor: { id: string; userId: string },
  studentId: string,
): Promise<boolean> {
  if (!tutor.id || !tutor.userId || !studentId) return false;
  const one = { select: { id: true } } as const;
  const sources: Array<Promise<unknown>> = [
    prisma.teachingSession.findFirst({ where: { tutorId: tutor.id, studentId }, ...one }),
    prisma.tuitionPackage.findFirst({ where: { tutorId: tutor.id, studentId }, ...one }),
    prisma.demoBooking.findFirst({
      where: { tutorId: tutor.userId, studentId, status: { in: [...ACCEPTED_DEMO_STATUSES] } },
      ...one,
    }),
    prisma.demoRequest.findFirst({
      where: { tutorId: tutor.id, studentId, status: { in: [...ACCEPTED_REQUEST_STATUSES] } },
      ...one,
    }),
    prisma.tutorProposal.findFirst({ where: { tutorId: tutor.id, state: "booked", request: { studentId } }, ...one }),
    prisma.conversation.findFirst({ where: { tutorId: tutor.userId, studentId, permanent: true }, ...one }),
  ];
  // A source that cannot be read (an unmigrated table, a blip) counts as "no":
  // this is a permission check, and failing closed costs one refused chat.
  const found = await Promise.all(sources.map((query) => Promise.resolve(query).catch(() => null)));
  return found.some(Boolean);
}
