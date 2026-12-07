import "server-only";

import { prisma } from "@/lib/db";

import { type PreflightSummary, summarisePreflight } from "./preflight";
import { isStudioNotMigrated } from "./provision";

/**
 * Each person's most recent pre-flight — the tutor's lobby queue reads it, and
 * the admin Studio console may (pass `sessionId: null` there).
 *
 * One indexed `findFirst` per person rather than one big read: a queue is one
 * to three people, and a shared `take` would let one person's many checks
 * crowd out everybody else's. Before the phase14 migration the table is
 * missing and the queue simply shows no check — never a broken lobby.
 */
export async function lastPreflights(
  userIds: string[],
  sessionId: string | null,
): Promise<Map<string, PreflightSummary>> {
  const found = new Map<string, PreflightSummary>();
  if (userIds.length === 0) return found;
  try {
    const rows = await Promise.all(
      userIds.map((userId) =>
        prisma.studioPreflight.findFirst({
          where: { userId },
          orderBy: { createdAt: "desc" },
          select: { userId: true, results: true, createdAt: true, sessionId: true },
        }),
      ),
    );
    for (const row of rows) {
      const summary = row ? summarisePreflight(row, sessionId) : null;
      if (row && summary) found.set(row.userId, summary);
    }
  } catch (error) {
    // A device-check line is decoration on the admit queue: never let it fail the lobby poll.
    if (!isStudioNotMigrated(error)) console.error("[studio/preflight] could not read last checks:", error);
  }
  return found;
}
