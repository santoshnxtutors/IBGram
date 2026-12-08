import "server-only";

import { prisma } from "@/lib/db";
import { canOpen, loadChildren, VIEW_SCOPES } from "@/lib/student/payments";

import { ensureStudioRoom, isStudioNotMigrated } from "./provision";

/**
 * A parent's seat in their child's class, asked for from the parent portal.
 *
 * Never automatic: `ensureStudioRoom` seats only the tutor and the student,
 * because a parent in every lesson would be a silent fourth person. A parent
 * appears only by pressing "Sit in", and even then knocks — `needsAdmission`
 * holds a parent at the door until the tutor lets them in, and the token is
 * not issued before that.
 *
 * The family rules decide who is a parent, never the caller: the class's
 * student must be a child this account holds an active parent or guardian
 * place for, with the classes scope (`loadChildren`, `family.ts`). The answer
 * is the same for a class that is not their child's and one that does not
 * exist, so the button cannot be used to find out which class ids are real.
 */

export type ParentSeatResult = { ok: true } | { ok: false; reason: "refused" | "not-migrated" };

export async function seatParent(sessionId: string, parentUserId: string): Promise<ParentSeatResult> {
  const session = await prisma.teachingSession.findUnique({
    where: { id: sessionId },
    select: { studentId: true, mode: true },
  });
  // In person there is no room to sit in.
  if (!session?.studentId || session.mode === "in-person" || session.studentId === parentUserId) {
    return { ok: false, reason: "refused" };
  }

  const children = await loadChildren(parentUserId);
  const child = children.find((row) => row.studentId === session.studentId);
  if (!child || !canOpen(child, VIEW_SCOPES.classes)) return { ok: false, reason: "refused" };

  const room = await ensureStudioRoom(sessionId);
  if (!room.ok) return { ok: false, reason: "notMigrated" in room ? "not-migrated" : "refused" };

  try {
    // `skipDuplicates`: pressing it twice is one seat, and a seat that already
    // exists — with its join history — is never touched.
    await prisma.studioParticipant.createMany({
      data: [{ roomId: room.roomId, userId: parentUserId, role: "parent" }],
      skipDuplicates: true,
    });
  } catch (error) {
    if (isStudioNotMigrated(error)) return { ok: false, reason: "not-migrated" };
    throw error;
  }
  return { ok: true };
}
