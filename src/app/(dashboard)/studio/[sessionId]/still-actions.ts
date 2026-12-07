"use server";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { boardSnapshot } from "@/lib/studio/doubts";
import { isMissingSchema } from "@/lib/student/payments";

/**
 * One saved board, for somebody who was in the class.
 *
 * A `"use server"` export is a public POST endpoint, so both ids are claims.
 * The viewer comes from the session cookie and goes into the `where` with the
 * class id: the class is found only if the caller is its student or its tutor,
 * and `boardSnapshot` then refuses any still that is not from that class. A
 * guessed snapshot id therefore reads nothing, which is the whole reason
 * `boardSnapshot` takes the class at all.
 *
 * Fetched on demand rather than sent with the page: a still is the entire
 * open board, often hundreds of kilobytes, and a homework list or a lesson
 * record that shipped every board up front would be the slowest page in the
 * dashboard for the student least likely to open one.
 *
 * Refusals are a bare `{ ok: false }`. The viewer can do nothing different
 * between "not your class" and "that board was erased", and telling them
 * which is telling a prober which ids exist.
 */
export async function loadBoardStillAction({
  sessionId,
  snapshotId,
}: {
  sessionId: string;
  snapshotId: string;
}): Promise<{ ok: true; elements: unknown[] } | { ok: false }> {
  if (typeof sessionId !== "string" || typeof snapshotId !== "string") return { ok: false };

  const user = await getServerUser();
  if (!user?.id) return { ok: false };

  try {
    const session = await prisma.teachingSession.findFirst({
      where: { id: sessionId, OR: [{ studentId: user.id }, { tutor: { userId: user.id } }] },
      select: { id: true },
    });
    if (!session) return { ok: false };

    const still = await boardSnapshot(snapshotId, session.id);
    return still ? { ok: true, elements: still.elements } : { ok: false };
  } catch (error) {
    if (isMissingSchema(error)) return { ok: false };
    throw error;
  }
}
