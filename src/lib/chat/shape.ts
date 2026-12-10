/**
 * How a thread row is shaped for a screen.
 *
 * Helpers extracted here because both read paths need them: the
 * `Conversation` path in `service.ts` and the `Thread` path in
 * `src/lib/threads/reads.ts` that step 4 of the §5.4 migration flips to.
 *
 * ## Why not just import them from `service.ts`
 *
 * Because `service.ts` imports the step-4 read path to delegate to it, so
 * importing back would make the two modules circular. Under ESM that is not
 * always fatal, but `displayName` is a `const` arrow function at module scope,
 * and a cycle that reaches it before its initialiser has run throws
 * "Cannot access 'displayName' before initialization" — at runtime, on a route
 * that typechecks perfectly.
 *
 * ## Why not a copy in each path
 *
 * That was the first attempt and it was wrong within minutes. The copy read
 * `Tutor.photoUrl` where the original reads `avatarUrl`, dropped the
 * `deletedAt: null` filter so deleted tutors' photos came back, skipped
 * `normaliseImageUrl`, and ordered `previewOf`'s branches differently so a
 * photo with a caption previewed as "Photo" on one path and the caption on the
 * other. Every one of those is a silent difference between two code paths that
 * are supposed to be indistinguishable — which is exactly what step 4's
 * verification is checking for. One definition, imported twice.
 */
import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";

import { normaliseImageUrl } from "@/lib/media-url";
import { after, before } from "@/lib/threads/stream";

/** The columns a thread shows about the other party. */
export const PARTY = { id: true, firstName: true, lastName: true, email: true, avatarUrl: true } as const;

/** Every column a rendered message needs, including its reply target. */
export const MESSAGE_FIELDS = {
  id: true,
  senderId: true,
  body: true,
  kind: true,
  attachmentUrl: true,
  attachmentName: true,
  attachmentMime: true,
  attachmentSize: true,
  meta: true,
  createdAt: true,
  readAt: true,
  deletedAt: true,
  replyToId: true,
  replyTo: { select: { id: true, body: true, kind: true, senderId: true, deletedAt: true } },
} as const;

export const displayName = (u: { firstName: string | null; lastName: string | null; email: string }) =>
  [u.firstName, u.lastName].filter(Boolean).join(" ") || u.email;

/**
 * The other side of a chat, as this viewer may see them.
 *
 * A tutor never receives a student's email (teacherplan Decision 6: the chat
 * is the channel) — not as a field, and not as the fallback name a nameless
 * account would otherwise show. Every list and thread payload builds the other
 * party through this, so one rule covers both read paths.
 */
export function partyFor(
  viewerRole: "tutor" | "student",
  u: { firstName: string | null; lastName: string | null; email: string },
): { name: string; email: string } {
  const named = [u.firstName, u.lastName].filter(Boolean).join(" ");
  return viewerRole === "tutor" ? { name: named || "Student", email: "" } : { name: named || u.email, email: u.email };
}

/**
 * The photo on a tutor's public profile, keyed by their login id.
 *
 * A tutor who signed up with Google has that account picture on `User`, while
 * the photo they (or admin) actually put on the profile sits on `Tutor` — the
 * chat must show the second one.
 */
export async function tutorPhotos(userIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(userIds)].filter(Boolean);
  if (ids.length === 0) return new Map();
  const rows = await prisma.tutor.findMany({
    where: { userId: { in: ids }, deletedAt: null, avatarUrl: { not: null } },
    select: { userId: true, avatarUrl: true },
  });
  const map = new Map<string, string>();
  for (const row of rows) {
    const url = normaliseImageUrl(row.avatarUrl);
    if (row.userId && url) map.set(row.userId, url);
  }
  return map;
}

/** What the bubble shows in the sidebar preview when there is no text. */
export function previewOf(
  m: { kind: string; body: string; deletedAt?: Date | null } | undefined,
): string | null {
  if (!m) return null;
  if (m.deletedAt) return "This message was deleted";
  if (m.body.trim()) return m.body.slice(0, 120);
  if (m.kind === "image") return "📷 Photo";
  if (m.kind === "audio") return "🎤 Voice message";
  if (m.kind === "file") return "📎 Attachment";
  if (m.kind === "meet") return "📹 Google Meet";
  return null;
}

/** How many threads a list holds, and how many messages a thread opens with (and each "load older" adds). */
export const LIST_MAX = 50;
export const PAGE_SIZE = 100;

type MessageRow = Prisma.MessageGetPayload<{ select: typeof MESSAGE_FIELDS }>;

/** A stored row as one viewer sees it: whose it is, and an unsent message emptied. */
export function shapeMessage(m: MessageRow, viewerId: string) {
  return {
    ...m,
    mine: m.senderId === viewerId,
    // An unsent message keeps its place in the thread and nothing else.
    body: m.deletedAt ? "" : m.body,
    attachmentUrl: m.deletedAt ? null : m.attachmentUrl,
    meta: m.deletedAt ? null : m.meta,
    replyTo: m.replyTo
      ? { ...m.replyTo, body: m.replyTo.deletedAt ? "" : m.replyTo.body, mine: m.replyTo.senderId === viewerId }
      : null,
  };
}

/** Which page of a thread: the newest, the one before a message ("load older"), or what came after one (a poll). */
export type PageCursor = { before?: string | null; after?: string | null };

/**
 * One page of a thread's messages, oldest first.
 *
 * The newest `PAGE_SIZE` by default. It used to be the OLDEST 500, so once a
 * thread passed 500 messages every poll replaced the screen with its first
 * 500 and the new ones — including what the stream had just added — vanished.
 *
 * Reads only. Marking messages read is `markRead`, on a POST: a GET that
 * writes ran an UPDATE across the whole thread on every five-second poll.
 *
 * `firstUnreadId` is looked for inside the page. Opening a thread marks all of
 * it read, so what is unread is always the newest stretch, and the page holds
 * it unless more than a page arrived unseen — then the divider sits above the
 * page instead of somewhere in it.
 */
export async function messagePage(
  scope: { conversationId: string } | { threadId: string },
  viewerId: string,
  cursor: PageCursor = {},
) {
  const anchorId = cursor.after || cursor.before || null;
  const anchor = anchorId
    ? await prisma.message.findFirst({ where: { ...scope, id: anchorId }, select: { id: true, createdAt: true } })
    : null;
  const forward = Boolean(cursor.after && anchor);
  const position = anchor ? { at: anchor.createdAt, id: anchor.id } : null;

  const rows = await prisma.message.findMany({
    where: { ...scope, ...(position ? (forward ? after(position) : before(position)) : {}) },
    orderBy: forward ? [{ createdAt: "asc" }, { id: "asc" }] : [{ createdAt: "desc" }, { id: "desc" }],
    take: PAGE_SIZE + 1,
    select: MESSAGE_FIELDS,
  });

  const more = rows.length > PAGE_SIZE;
  const page = rows.slice(0, PAGE_SIZE);
  if (!forward) page.reverse();
  const messages = page.map((m) => shapeMessage(m, viewerId));

  return {
    messages,
    /** There is history before this page. Only a backwards page can say. */
    hasOlder: !forward && more,
    firstUnreadId: messages.find((m) => !m.mine && !m.readAt)?.id ?? null,
  };
}

export type ThreadTail = {
  last: { body: string; kind: string; createdAt: Date; senderId: string; deletedAt: Date | null } | undefined;
  unread: number;
};

/**
 * What a thread list shows of each thread — its newest message, and how many
 * of the other side's messages the viewer has not read — in one statement.
 *
 * Not through Prisma's relation include. Without the `relationJoins` preview a
 * nested `messages: { take: 1 }` is one query with no LIMIT whose results are
 * cut down in memory, so every list call read every message of every thread
 * the viewer is in; and a relation `_count` with a filter aggregates the whole
 * Message table before joining. Here each thread is one probe of the
 * (thread, createdAt) index: LIMIT 1 for the preview, LIMIT 100 for the count.
 *
 * ponytail: unread is counted among the newest 100 messages, so a badge tops
 * out at 100 per thread; an exact count needs a (thread, readAt) index.
 */
export async function threadTails(
  column: "conversationId" | "threadId",
  ids: string[],
  viewerId: string,
): Promise<Map<string, ThreadTail>> {
  if (ids.length === 0) return new Map();
  // One of the two literals in the signature, never input.
  const key = Prisma.raw(`"${column}"`);
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      body: string | null;
      kind: string | null;
      createdAt: Date | null;
      senderId: string | null;
      deletedAt: Date | null;
      unread: number;
    }>
  >`
    SELECT t.id, last.body, last.kind, last."createdAt", last."senderId", last."deletedAt",
           (SELECT count(*)::int
              FROM (SELECT m."readAt", m."senderId" FROM "Message" m
                     WHERE m.${key} = t.id ORDER BY m."createdAt" DESC LIMIT 100) recent
             WHERE recent."readAt" IS NULL AND recent."senderId" <> ${viewerId}) AS unread
      FROM unnest(${ids}::text[]) AS t(id)
      LEFT JOIN LATERAL (
        SELECT m.body, m.kind, m."createdAt", m."senderId", m."deletedAt" FROM "Message" m
         WHERE m.${key} = t.id ORDER BY m."createdAt" DESC LIMIT 1
      ) last ON true`;

  return new Map(
    rows.map((row) => [
      row.id,
      {
        last: row.createdAt
          ? {
              body: row.body ?? "",
              kind: row.kind ?? "text",
              createdAt: row.createdAt,
              senderId: row.senderId ?? "",
              deletedAt: row.deletedAt,
            }
          : undefined,
        unread: Number(row.unread) || 0,
      },
    ]),
  );
}
