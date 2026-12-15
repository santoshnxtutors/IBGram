import "server-only";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { perKeyLimit } from "@/lib/rate-limit";
import { admittedTo } from "@/lib/studio/admission";
import { parentMayStay } from "@/lib/studio/parent-seat";

/**
 * Everything one person may send into one room in a minute, and as much again
 * at its doorway.
 *
 * The busiest a tutor gets is about 120: 29 on timers (20 note drafts, 4
 * breakout polls, 3 essay saves, 2 boards), 14 reads as the room opens, some 25
 * presses (polls, hands, pages, whispers), and 51 more if a crashed tab is
 * fetching fifty board pages back. Four times that, so a script meets it and a
 * lesson never does.
 *
 * The doorway has its own count because other people can use it up: anybody in
 * the room can ring the lobby, and every ring has the tutor's browser read it
 * again. On one count, a student ringing in a loop would have the tutor's mute,
 * board saves and End refused for the rest of the minute.
 *
 * ponytail: `perKeyLimit` counts in each process, and forgets everybody once it
 * holds 5,000 counts, so this stops a flood and is not an exact quota.
 * `sharedLimit` would be one, at a query for every call.
 */
const tooMany = perKeyLimit(500, 60_000);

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
  // The type is a promise the caller did not make: an action's arguments are
  // whatever was posted. Capped because it becomes a key in this process.
  if (typeof roomId !== "string" || !roomId || roomId.length > 64) return null;

  const user = await getServerUser();
  if (!user?.id) return null;
  if (tooMany(`${user.id}:${roomId}:${waiting ? "door" : "room"}`)) return null;

  const seat = await prisma.studioParticipant.findUnique({
    where: { roomId_userId: { roomId, userId: user.id } },
    select: { userId: true, role: true, invisible: true, removed: true },
  });
  if (!seat || seat.removed) return null;
  // A student or parent still in the waiting room has a seat but no say in the
  // class: no chat, no votes, no documents, no doubts. Only the doorway itself
  // (knock, lobby status, pre-flight) opts in with `waiting` — and even there a
  // parent has to be the child's parent still, which `admittedTo` asks as well.
  const welcome = waiting
    ? seat.role !== "parent" || (await parentMayStay(roomId, seat.userId))
    : await admittedTo(roomId, seat);
  return welcome ? seat : null;
}

/** The room and its class times, unless it has ended. */
export async function liveRoom(roomId: string) {
  const room = await prisma.studioRoom.findUnique({
    where: { id: roomId },
    select: { status: true, session: { select: { scheduledAt: true, durationMinutes: true } } },
  });
  return room && room.status !== "ended" ? room : null;
}
