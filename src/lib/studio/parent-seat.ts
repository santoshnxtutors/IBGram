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

/** The one rule, asked when the seat is given and again whenever it is used. */
async function isTheirChildsClass(
  session: { studentId: string | null; mode: string } | null | undefined,
  parentUserId: string,
): Promise<boolean> {
  // In person there is no room to sit in.
  if (!session?.studentId || session.mode === "in-person" || session.studentId === parentUserId) return false;
  const child = (await loadChildren(parentUserId)).find((row) => row.studentId === session.studentId);
  return child !== undefined && canOpen(child, VIEW_SCOPES.classes);
}

/** A parent whose link still holds, as `roomId:userId` → when to ask again. Full, it drops its oldest entry. */
const LINK_TTL_MS = 60_000;
const LINK_MAX = 5_000;
const linked = new Map<string, number>();

/**
 * Does the link that earned a parent this seat still hold?
 *
 * The seat is a row, and a row outlives the grant: without this a parent whose
 * place in the family has ended, or who has lost the classes scope, goes on
 * sitting in on the child's lessons. A yes is kept for a minute in this
 * process, which is how long access that was taken away can last; a no is
 * never kept, so access given back works at once.
 */
export async function parentMayStay(roomId: string, parentUserId: string): Promise<boolean> {
  const key = `${roomId}:${parentUserId}`;
  if ((linked.get(key) ?? 0) > Date.now()) return true;

  const room = await prisma.studioRoom.findUnique({
    where: { id: roomId },
    select: { session: { select: { studentId: true, mode: true } } },
  });
  if (!(await isTheirChildsClass(room?.session, parentUserId))) return false;

  linked.delete(key);
  if (linked.size >= LINK_MAX) linked.delete(linked.keys().next().value!);
  linked.set(key, Date.now() + LINK_TTL_MS);
  return true;
}

export async function seatParent(sessionId: string, parentUserId: string): Promise<ParentSeatResult> {
  const session = await prisma.teachingSession.findUnique({
    where: { id: sessionId },
    select: { studentId: true, mode: true },
  });
  if (!(await isTheirChildsClass(session, parentUserId))) return { ok: false, reason: "refused" };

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
