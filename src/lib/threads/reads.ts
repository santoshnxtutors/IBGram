/**
 * Step 4 of the §5.4 migration: reads served from `Thread`.
 *
 * Dual-write continues. This file is the *other* source for the same two
 * questions `src/lib/chat/service.ts` already answers from `Conversation`:
 *
 *   - what threads does this user have, newest first?
 *   - show me one thread.
 *
 * ## Why a separate file rather than branches inside the old functions
 *
 * The plan's rollback for step 4 is "flip reads back — one config value". That
 * is only true if the old path is still *there*, untouched and unreachable
 * from this one. Editing `listConversations` into a function with two internal
 * modes would mean the rollback runs code that has been modified since it last
 * worked, which is not a rollback — it is a second deployment under pressure.
 *
 * Keeping the two implementations side by side also makes the step's
 * verification expressible as a test. The plan asks for "error rate and unread
 * counts unchanged for 7 days"; the stronger local form of that claim is that
 * both paths return the *same* rows for the same data, which
 * `__tests__/read-parity.test.ts` asserts field by field. A read flip that
 * changes an unread count is the failure this is built to prevent: nobody
 * notices a number that is quietly wrong, and by the time they do, the old
 * path has been off for a week.
 *
 * ## Shape is a contract, not a detail
 *
 * Every function here returns exactly what its `service.ts` counterpart
 * returns, including the fields that look incidental — `previewMine`,
 * `firstUnreadId`, the `permanent` flag. Three dashboard surfaces destructure
 * these, and a missing key is `undefined` rather than an error: the UI renders
 * with a silently absent "new messages" line instead of failing. Parity is
 * checked by test, not by eye.
 */
import { prisma } from "@/lib/db";

import { markSeen, presenceOf } from "@/lib/chat/presence";
import {
  LIST_MAX,
  PARTY,
  displayName,
  messagePage,
  previewOf,
  threadTails,
  tutorPhotos,
  type PageCursor,
} from "@/lib/chat/shape";
import { visibleParticipants } from "@/lib/threads/types";

/**
 * The two kinds a dashboard user talks in. `team` is a staff surface, and a
 * `broadcast` is read-only here, through `broadcastsFor` below.
 */
const USER_KINDS = ["tutoring", "support"] as const;

/**
 * Every thread this user is in, newest activity first.
 *
 * The `Conversation` counterpart ran two queries — tutoring threads and then
 * support threads, merged and re-sorted in memory. Here both kinds live in one
 * table, so one query and one ordering serve both, and a support thread can no
 * longer be stranded at the bottom by a merge that forgot to sort.
 */
export async function listThreadsForUser(userId: string) {
  const rows = await prisma.thread.findMany({
    where: {
      kind: { in: [...USER_KINDS] },
      // `leftAt: null` is authorisation, not tidiness. A user who left must not
      // keep the thread in their list, and must not be able to reopen the
      // transcript by holding on to the URL.
      participants: { some: { userId, leftAt: null } },
    },
    orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
    // Previews and counts come from `threadTails`: a nested messages include
    // here read every message of every thread the viewer is in.
    take: LIST_MAX,
    select: {
      id: true,
      conversationId: true,
      kind: true,
      subject: true,
      status: true,
      permanent: true,
      lastMessageAt: true,
      createdAt: true,
      participants: {
        select: { userId: true, role: true, invisible: true, leftAt: true, user: { select: PARTY } },
      },
    },
  });

  /**
   * The viewer's own role decides what they may see, so it is read from their
   * participant row and never inferred from the thread.
   *
   * A closed tutoring thread stays visible to the tutor who closed it and
   * disappears for the student — the same rule the `Conversation` path applies
   * with `c.status === "active" || c.tutorId === userId`.
   */
  const visible = rows.filter((thread) => {
    if (thread.status === "active") return true;
    const mine = thread.participants.find((p) => p.userId === userId);
    return mine?.role === "tutor";
  });

  const tutorIds: string[] = [];
  for (const thread of visible) {
    for (const p of thread.participants) {
      if (p.role === "tutor" && p.userId !== userId) tutorIds.push(p.userId);
    }
  }
  const [photos, tails] = await Promise.all([
    tutorPhotos(tutorIds),
    threadTails(
      "threadId",
      visible.map((thread) => thread.id),
      userId,
    ),
  ]);

  const threads = visible.map((thread) => {
    const { last, unread } = tails.get(thread.id) ?? { last: undefined, unread: 0 };
    const mine = thread.participants.find((p) => p.userId === userId);
    const viewerRole = mine?.role === "tutor" ? ("tutor" as const) : ("student" as const);

    if (thread.kind === "support") {
      return {
        id: thread.id,
        viewerRole: "student" as const,
        status: thread.status,
        permanent: false,
        lastMessageAt: thread.lastMessageAt ?? thread.createdAt,
        unread,
        other: { id: "operations", name: "IB Gram operations", email: "", avatarUrl: null },
        preview: previewOf(last) ?? thread.subject,
        previewMine: last ? last.senderId === userId : false,
        kind: "support" as const,
      };
    }

    /**
     * The other party, with invisible observers removed first.
     *
     * `visibleParticipants` is the privacy rule from §5.4, and it belongs here
     * and not in a `.filter(p => !p.invisible)`: an operations observer sitting
     * in a tutoring thread must never surface as the person the student is
     * talking to. Without this, a student whose thread was being observed would
     * see the conversation retitled to a staff member's name.
     */
    const others = visibleParticipants(thread.participants, { kind: "user", userId }).filter(
      (p) => p.userId !== userId,
    );
    const other =
      others.find((p) => (viewerRole === "tutor" ? p.role === "student" : p.role === "tutor")) ?? others[0];

    return {
      id: dashboardId(thread),
      viewerRole,
      status: thread.status,
      permanent: thread.permanent,
      lastMessageAt: thread.lastMessageAt,
      unread,
      other: {
        id: other?.user.id ?? "",
        name: other ? displayName(other.user) : "",
        email: other?.user.email ?? "",
        avatarUrl:
          (viewerRole === "student" && other ? photos.get(other.userId) : null) ?? other?.user.avatarUrl ?? null,
      },
      preview: previewOf(last),
      previewMine: last ? last.senderId === userId : false,
    };
  });

  // Announcements in the same list, newest activity first, as on the `Conversation` path.
  return [...threads, ...(await broadcastsFor(userId))].sort(byActivity);
}

/**
 * The id a dashboard holds for a thread: a mirrored tutoring thread's
 * CONVERSATION id, anything else its own.
 *
 * Step 4 flips reads only; dual-write continues. Every write keeps addressing
 * a tutoring thread by its conversation — a message, an attachment, a class
 * card, close and reopen, a read mark — and so do the stream, every `?c=` email
 * link and the presence keys. Listing `Thread.id` here made each of those a 404
 * the moment the flag was set, and renamed every open tab's threads under it
 * on the flip and again on the rollback. One id in both modes: the flag
 * changes where a row is read from, never what it is called.
 */
function dashboardId(thread: { id: string; conversationId: string | null }): string {
  return thread.conversationId ?? thread.id;
}

/** The order both read paths give one merged list: newest activity first, no activity last. */
export function byActivity(a: { lastMessageAt: Date | null }, b: { lastMessageAt: Date | null }): number {
  return (b.lastMessageAt?.getTime() ?? 0) - (a.lastMessageAt?.getTime() ?? 0);
}

/**
 * Who an announcement is from, in the shape of a conversation's other party.
 *
 * The subject stands in for a name: the list's "Announcement" tag already says
 * what it is, and "IB Gram" on every row would say nothing about which one.
 */
function announcer(subject: string | null) {
  return { id: "announcements", name: subject?.trim() || "Announcement", email: "", avatarUrl: null };
}

/**
 * The announcements this user received: an operations broadcast, or one from
 * their tutor. Read on both paths, because broadcasts were never in the old
 * model either.
 *
 * Read-only for the recipient: `kind: "broadcast"` is what the dashboard's
 * `sendRefusal` turns into "This is an announcement", and posting to the id
 * finds no conversation. Read state is the recipient's own `lastReadAt`, never
 * `Message.readAt`: every recipient shares the one message, so marking it read
 * for one would mark it read for all of them, and the sender's "read by" count
 * counts seats.
 */
export async function broadcastsFor(userId: string) {
  const rows = await prisma.thread.findMany({
    where: { kind: "broadcast", participants: { some: { userId, leftAt: null } } },
    orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
    take: LIST_MAX,
    select: {
      id: true,
      subject: true,
      status: true,
      lastMessageAt: true,
      createdAt: true,
      participants: { where: { userId }, select: { lastReadAt: true } },
    },
  });
  const tails = await threadTails(
    "threadId",
    rows.map((thread) => thread.id),
    userId,
  );

  return rows.map((thread) => {
    const last = tails.get(thread.id)?.last;
    const readAt = thread.participants[0]?.lastReadAt ?? null;
    return {
      id: thread.id,
      viewerRole: "student" as const,
      status: thread.status,
      permanent: false,
      lastMessageAt: thread.lastMessageAt ?? thread.createdAt,
      unread: last && last.senderId !== userId && (!readAt || readAt < last.createdAt) ? 1 : 0,
      other: announcer(thread.subject),
      preview: previewOf(last) ?? thread.subject,
      previewMine: last ? last.senderId === userId : false,
      kind: "broadcast" as const,
    };
  });
}

/**
 * One announcement, shaped like a conversation, for a recipient.
 *
 * Each message reads as read up to the recipient's own `lastReadAt`, so the
 * "new messages" line and the page's mark-read call follow this person, not
 * whoever opened it first.
 */
export async function getBroadcastForUser(userId: string, id: string, cursor: PageCursor = {}) {
  const thread = await prisma.thread.findFirst({
    where: { id, kind: "broadcast", participants: { some: { userId, leftAt: null } } },
    select: { id: true, subject: true, status: true, participants: { where: { userId }, select: { lastReadAt: true } } },
  });
  if (!thread) return null;

  const page = await messagePage({ threadId: id }, userId, cursor);
  const readUpTo = thread.participants[0]?.lastReadAt ?? null;
  const messages = page.messages.map((m) =>
    m.mine ? m : { ...m, readAt: readUpTo && readUpTo >= m.createdAt ? readUpTo : null },
  );

  return {
    id: thread.id,
    viewerRole: "student" as const,
    status: thread.status,
    permanent: false,
    firstUnreadId: messages.find((m) => !m.mine && !m.readAt)?.id ?? null,
    hasOlder: page.hasOlder,
    other: { ...announcer(thread.subject), online: false, typing: false },
    messages,
  };
}

/**
 * One thread, with a page of its messages, from `Thread`.
 *
 * Records the viewer as present and writes nothing, as on the `Conversation`
 * path: marking read is `markRead`'s POST.
 */
export async function getThreadForUser(userId: string, id: string, cursor: PageCursor = {}) {
  const thread = await prisma.thread.findFirst({
    where: {
      // The dashboards hold a mirrored thread by its conversation's id (see
      // `dashboardId`); its own id opens it too.
      OR: [{ id }, { conversationId: id }],
      kind: { in: [...USER_KINDS] },
      participants: { some: { userId, leftAt: null } },
    },
    select: {
      id: true,
      conversationId: true,
      kind: true,
      subject: true,
      status: true,
      permanent: true,
      participants: {
        select: { userId: true, role: true, invisible: true, leftAt: true, user: { select: PARTY } },
      },
    },
  });

  // Not found and not-a-participant are deliberately the same answer. A
  // distinguishable "exists but not yours" tells a prober that a thread id is
  // real, and the caller renders both as a 404 regardless. Last chance: an
  // announcement this user received.
  if (!thread) return getBroadcastForUser(userId, id, cursor);

  // Presence is keyed by the id the stream and the other side hold.
  const key = dashboardId(thread);
  markSeen(userId, key);

  const page = await messagePage({ threadId: thread.id }, userId, cursor);

  if (thread.kind === "support") {
    return {
      id: key,
      viewerRole: "student" as const,
      status: thread.status,
      permanent: false,
      firstUnreadId: page.firstUnreadId,
      hasOlder: page.hasOlder,
      other: {
        id: "operations",
        name: "IB Gram operations",
        // Blank on purpose: support is a queue, not a person, and a mailto:
        // here would point at whichever staff member replied last.
        email: "",
        avatarUrl: null,
        online: false,
        typing: false,
      },
      messages: page.messages,
    };
  }

  const mine = thread.participants.find((p) => p.userId === userId);
  const viewerRole = mine?.role === "tutor" ? ("tutor" as const) : ("student" as const);

  const others = visibleParticipants(thread.participants, { kind: "user", userId }).filter(
    (p) => p.userId !== userId,
  );
  const other =
    others.find((p) => (viewerRole === "tutor" ? p.role === "student" : p.role === "tutor")) ?? others[0];

  const photo =
    viewerRole === "student" && other ? (await tutorPhotos([other.userId])).get(other.userId) : null;

  return {
    id: key,
    viewerRole,
    status: thread.status,
    permanent: thread.permanent,
    firstUnreadId: page.firstUnreadId,
    hasOlder: page.hasOlder,
    other: {
      id: other?.user.id ?? "",
      name: other ? displayName(other.user) : "",
      email: other?.user.email ?? "",
      avatarUrl: photo ?? other?.user.avatarUrl ?? null,
      ...presenceOf(other?.user.id ?? "", key),
    },
    messages: page.messages,
  };
}
