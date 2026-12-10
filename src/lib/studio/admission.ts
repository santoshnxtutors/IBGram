import "server-only";

import { prisma } from "@/lib/db";
import { ADMIT_KIND, KNOCK_KIND, isAdmitted, recordsFromEvents } from "@/lib/studio/lobby";
import { needsAdmission } from "@/lib/studio/tokens";

/**
 * Has the tutor let this seat in? Roles that never queue are always in.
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
  const rows = await prisma.studioEvent.findMany({
    where: { roomId, kind: { in: [KNOCK_KIND, ADMIT_KIND] } },
    // Newest first with a ceiling: "what happened most recently" (see join.ts).
    orderBy: { at: "desc" },
    take: 200,
    select: { kind: true, actorUserId: true, at: true, payload: true },
  });
  return isAdmitted(recordsFromEvents(rows), seat.userId);
}
