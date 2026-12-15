import "server-only";

import { prisma } from "@/lib/db";
import { ADMIT_KIND, KNOCK_KIND, type LobbyRecord, recordsFromEvents } from "@/lib/studio/lobby";
import { parentMayStay } from "@/lib/studio/parent-seat";
import { needsAdmission } from "@/lib/studio/tokens";

/**
 * The newest thing the door has on record about one person: their own knock,
 * or an admit that names them. Null for somebody it has never heard of.
 *
 * Their own rows, never a window over the whole room's: one waiting seat
 * knocking in a loop would push everybody else's admit out of such a window,
 * and put the class back in the waiting room.
 */
export async function lastAtTheDoor(roomId: string, userId: string): Promise<LobbyRecord | null> {
  const row = await prisma.studioEvent.findFirst({
    where: {
      roomId,
      OR: [
        { kind: KNOCK_KIND, actorUserId: userId },
        { kind: ADMIT_KIND, payload: { path: ["userId"], equals: userId } },
      ],
    },
    orderBy: { at: "desc" },
    select: { kind: true, actorUserId: true, at: true, payload: true },
  });
  return row ? (recordsFromEvents([row])[0] ?? null) : null;
}

/**
 * Who is known to have been let in, as `roomId:userId` → when to ask again.
 *
 * Every action an admitted student sends asks this, and the answer does not
 * change: admission is for the whole class, and a removed seat is refused
 * before anybody asks. Only a yes is kept, because a no is what the tutor's
 * next press changes. Full, it drops its oldest entry.
 */
const ADMITTED_TTL_MS = 10 * 60_000;
const ADMITTED_MAX = 50_000;
const admitted = new Map<string, number>();

/**
 * Has the tutor let this seat in? Roles that never queue are always in, and a
 * parent is in only while they are still the child's parent.
 *
 * The same record `join.ts` gates the media token on — the lobby's own events,
 * written only by the server. Without this a waiting student or parent had
 * every side channel the room has (chat, polls, doubts, the IA/EE document,
 * breakouts) while their own screen said "waiting to come in".
 */
export async function admittedTo(
  roomId: string,
  seat: { userId: string; role: string; invisible?: boolean },
): Promise<boolean> {
  if (!needsAdmission(seat)) return true;
  // Before the memory below: this is the one answer that can be taken back.
  if (seat.role === "parent" && !(await parentMayStay(roomId, seat.userId))) return false;

  const key = `${roomId}:${seat.userId}`;
  if ((admitted.get(key) ?? 0) > Date.now()) return true;
  if ((await lastAtTheDoor(roomId, seat.userId))?.kind !== "admit") return false;

  admitted.delete(key);
  if (admitted.size >= ADMITTED_MAX) admitted.delete(admitted.keys().next().value!);
  admitted.set(key, Date.now() + ADMITTED_TTL_MS);
  return true;
}
