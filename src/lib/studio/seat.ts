import "server-only";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { admittedTo } from "@/lib/studio/admission";

/**
 * The signed-in user's seat in this room, or null. Never trusts the caller.
 *
 * Every in-room server action used to carry its own copy of this lookup, and
 * none of the copies read `removed`: somebody ops had put out of a class could
 * go on writing its record — snapshotting a board ops had just erased back
 * into the lesson's evidence, pinning doubts, knocking into the tutor's queue.
 * One lookup, so a removed seat is no seat everywhere at once.
 *
 * It does not refuse an ended room: the lobby and whisper reads still run
 * after End. The writes that leave evidence ask `liveRoom` as well.
 */
export async function participantOf(roomId: string, { waiting = false }: { waiting?: boolean } = {}) {
  const user = await getServerUser();
  if (!user?.id) return null;

  const seat = await prisma.studioParticipant.findUnique({
    where: { roomId_userId: { roomId, userId: user.id } },
    select: { userId: true, role: true, invisible: true, removed: true },
  });
  if (!seat || seat.removed) return null;
  // A student or parent still in the waiting room has a seat but no say in the
  // class: no chat, no votes, no documents, no doubts. Only the doorway itself
  // (knock, lobby status, pre-flight) opts in with `waiting`.
  if (!waiting && !(await admittedTo(roomId, seat))) return null;
  return seat;
}


/** The room and its class times, unless it has ended. */
export async function liveRoom(roomId: string) {
  const room = await prisma.studioRoom.findUnique({
    where: { id: roomId },
    select: { status: true, session: { select: { scheduledAt: true, durationMinutes: true } } },
  });
  return room && room.status !== "ended" ? room : null;
}
