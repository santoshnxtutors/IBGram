"use server";

import { prisma } from "@/lib/db";
import { preflightResultsSchema } from "@/lib/studio/preflight";
import { isStudioNotMigrated } from "@/lib/studio/provision";
import { participantOf } from "@/lib/studio/seat";

/**
 * Keep what this person's pre-flight found, so the tutor sees it in the lobby
 * and ops can see it when a class goes wrong.
 *
 * The user comes from the session (via the seat), the class from the room —
 * nothing the browser names is trusted beyond the room id, which only counts if
 * the caller is seated in it. Silent on refusal, like every in-room action.
 * Before the phase14 migration the table is missing; the check still ran, it is
 * just not kept.
 */
export async function savePreflightAction({
  roomId,
  results,
}: {
  roomId: string;
  results: unknown;
}): Promise<{ ok: boolean }> {
  if (typeof roomId !== "string" || !roomId || roomId.length > 64) return { ok: false };
  const participant = await participantOf(roomId, { waiting: true });
  if (!participant) return { ok: false };

  const parsed = preflightResultsSchema.safeParse(results);
  if (!parsed.success) return { ok: false };

  try {
    const room = await prisma.studioRoom.findUnique({ where: { id: roomId }, select: { sessionId: true } });
    await prisma.studioPreflight.create({
      data: { userId: participant.userId, sessionId: room?.sessionId ?? null, results: parsed.data },
    });
    return { ok: true };
  } catch (error) {
    if (isStudioNotMigrated(error)) return { ok: false };
    throw error;
  }
}
