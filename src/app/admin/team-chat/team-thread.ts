import "server-only";

import { prisma } from "@/lib/db";

import { isMissingTableError } from "../_lib/access";
import { MESSAGE_WINDOW, MIGRATION_PENDING, TEAM_DIRECT, personName } from "../_lib/threads";

/** One line of a team thread, as the page and the stream both deliver it. */
export type TeamMessage = {
  id: string;
  senderId: string;
  body: string;
  kind: string;
  /** ISO strings: this crosses to a client component. */
  createdAt: string;
  deletedAt: string | null;
};

export type TeamThreadView = {
  id: string;
  title: string;
  direct: boolean;
  status: string;
  /** Everybody still in it, the viewer included, by user id. */
  names: Record<string, string>;
  /** A direct thread's other half: whose presence and typing the page shows. */
  counterpart: { id: string; name: string } | null;
  /** The newest MESSAGE_WINDOW, oldest first. */
  messages: TeamMessage[];
  hasOlder: boolean;
};

export function toTeamMessage(row: {
  id: string;
  senderId: string;
  body: string;
  kind: string;
  createdAt: Date;
  deletedAt: Date | null;
}): TeamMessage {
  return {
    id: row.id,
    senderId: row.senderId,
    // An unsent line keeps its place and nothing else.
    body: row.deletedAt ? "" : row.body,
    kind: row.kind,
    createdAt: row.createdAt.toISOString(),
    deletedAt: row.deletedAt?.toISOString() ?? null,
  };
}

/**
 * One team thread for one of the people in it.
 *
 * The seat is the authorisation: not a participant, left, or not a team thread
 * is the same `null` as no thread at all, and the page renders all of them as
 * a 404. Reading somebody else's thread is `/admin/conversations`, where the
 * read is logged; team chat is not a way around that log.
 */
export async function loadTeamThread(
  threadId: string,
  viewerId: string,
): Promise<{ thread: TeamThreadView | null; error: string | null }> {
  try {
    const row = await prisma.thread.findFirst({
      where: { id: threadId, kind: "team", participants: { some: { userId: viewerId, leftAt: null } } },
      select: {
        id: true,
        subject: true,
        status: true,
        contextType: true,
        participants: {
          where: { leftAt: null },
          select: { userId: true, user: { select: { firstName: true, lastName: true, username: true } } },
        },
      },
    });
    if (!row) return { thread: null, error: null };

    // Its own query with a LIMIT: a nested `messages: { take }` reads the
    // whole thread and trims it in memory.
    const recent = await prisma.message.findMany({
      where: { threadId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: MESSAGE_WINDOW + 1,
      select: { id: true, senderId: true, body: true, kind: true, createdAt: true, deletedAt: true },
    });

    const names = Object.fromEntries(row.participants.map((p) => [p.userId, personName(p.user)]));
    const others = row.participants.filter((p) => p.userId !== viewerId);
    const direct = row.contextType === TEAM_DIRECT;
    const counterpart = direct && others[0] ? { id: others[0].userId, name: names[others[0].userId]! } : null;

    return {
      thread: {
        id: row.id,
        title: row.subject ?? (others.map((p) => names[p.userId]).join(", ") || "Just you"),
        direct,
        status: row.status,
        names,
        counterpart,
        messages: recent.slice(0, MESSAGE_WINDOW).reverse().map(toTeamMessage),
        hasOlder: recent.length > MESSAGE_WINDOW,
      },
      error: null,
    };
  } catch (error) {
    if (isMissingTableError(error)) return { thread: null, error: MIGRATION_PENDING };
    throw error;
  }
}
