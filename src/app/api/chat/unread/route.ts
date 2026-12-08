import { getServerUser } from "@/lib/auth/server";
import { LIST_MAX, threadTails } from "@/lib/chat/shape";
import { prisma } from "@/lib/db";
import { isMissingTableError } from "@/lib/db-errors";
import { threadsAreAuthoritative, threadsTableReady } from "@/lib/threads/dual-write";
import { broadcastsFor, listThreadsForUser } from "@/lib/threads/reads";

export const dynamic = "force-dynamic";

/**
 * The Messages badge's number, and nothing else.
 *
 * The badge used to fetch the whole `/api/chat/conversations/` list to add up
 * one column of it: both parties of every conversation joined in, tutor photos
 * looked up, every preview shaped — all thrown away by the sidebar. This
 * counts the same threads with the same `threadTails` count, from id-only
 * queries.
 *
 * Same threads as `listConversations` (src/lib/chat/service.ts): the newest
 * LIST_MAX conversations the viewer may still see, their support threads, and
 * their announcements; in thread mode, `listThreadsForUser`'s rows. A source
 * added to that list is a source to add here, or the badge and the list's own
 * counts disagree.
 */
export async function GET() {
  const user = await getServerUser();
  if (!user) return Response.json({ error: "Not signed in." }, { status: 401 });
  return Response.json({ unread: await unreadTotal(user.id) });
}

const sum = (values: Iterable<number>) => [...values].reduce((total, value) => total + value, 0);

async function unreadTotal(userId: string): Promise<number> {
  // One module serves the list in thread mode, and its rows carry the counts.
  if (await threadsAreAuthoritative()) {
    return sum((await listThreadsForUser(userId)).map((row) => row.unread));
  }

  const rows = await prisma.conversation.findMany({
    where: { OR: [{ studentId: userId }, { tutorId: userId }] },
    orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
    take: LIST_MAX,
    select: { id: true, status: true, tutorId: true },
  });
  // A closed thread stays visible to the tutor who closed it, not to the student.
  const visible = rows.filter((c) => c.status === "active" || c.tutorId === userId).map((c) => c.id);

  const [tutoring, support, broadcasts] = await Promise.all([
    threadTails("conversationId", visible, userId),
    supportUnread(userId),
    threadsTableReady().then((ready) => (ready ? broadcastsFor(userId) : [])),
  ]);

  return (
    sum([...tutoring.values()].map((tail) => tail.unread)) +
    support +
    sum(broadcasts.map((row) => row.unread))
  );
}

/** The viewer's support threads. Where the Phase 7 tables are missing there are none to count. */
async function supportUnread(userId: string): Promise<number> {
  try {
    const rows = await prisma.thread.findMany({
      where: { kind: "support", participants: { some: { userId, leftAt: null } } },
      orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
      take: LIST_MAX,
      select: { id: true },
    });
    const tails = await threadTails(
      "threadId",
      rows.map((row) => row.id),
      userId,
    );
    return sum([...tails.values()].map((tail) => tail.unread));
  } catch (caught) {
    if (isMissingTableError(caught)) return 0;
    throw caught;
  }
}
