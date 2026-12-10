import "server-only";

import type { Prisma } from "@prisma/client";

import type { ThreadDetail, ThreadMessage, ThreadParticipantView } from "@/components/threads/types";
import { ATTACHMENT_EXT, AUDIO_MIME, IMAGE_MIME } from "@/lib/chat/attachments";
import { ATTACHMENT_MAX_BYTES, MESSAGE_MAX, deleteMessage } from "@/lib/chat/service";
import { MESSAGE_FIELDS, PARTY, displayName, tutorPhotos } from "@/lib/chat/shape";
import { prisma } from "@/lib/db";
import { SEND_REFUSAL_MESSAGES, sendRefusal, visibleParticipants } from "@/lib/threads/types";
import { storeUpload } from "@/lib/uploads";
import { blockRefusalAmong } from "@/lib/chat/safety";

import { isStudioNotMigrated } from "./provision";
import { admittedTo } from "./admission";

/**
 * The in-class chat, as a Phase 7 thread.
 *
 * §5.7.6: *"a Phase 7 `Thread` of kind `classroom`, so attachments, replies,
 * unsend and read receipts come free."* They only come free if the chat IS
 * that thread. The classroom used to run its own — a wire format with its own
 * length cap and a bare text box — and every one of those features would have
 * had to be built a second time, then kept in step with the first.
 *
 * So the message STORE is `Message`, in a thread keyed to the room, drawn by
 * the `ThreadView` every other conversation uses. Two things stay the
 * Studio's own, and neither is a store:
 *
 *   - the live transport is the room's data channel, which carries a text-less
 *     `chat` ping (`channel.ts`) telling the other browsers to re-read;
 *   - the evidence trail is `StudioEvent`. §5.7.8 made the chat part of what
 *     replaces a recording, and unsend blanks the `Message` — so the `chat`
 *     event, written in the same transaction as the message, keeps the words.
 *
 * ## The room's roster decides, not the thread's
 *
 * `StudioParticipant` is what `decideJoin` reads, so a chat that disagreed
 * with it would let somebody talk in a lesson they cannot enter. The thread's
 * participant rows are kept in step with the roster (checked on every call,
 * written when it moved), so the thread is a real thread everywhere else — the
 * admin inbox reads them.
 *
 * ## Created on first open, not by `ensureStudioRoom`
 *
 * The first chat call of a class creates its thread, which is the moment
 * somebody actually walks into the room. Creating it inside provisioning would
 * also create one for every class `startClass` schedules from a tutoring chat,
 * most of which are days away and some of which never happen.
 */

export const CLASSROOM_KIND = "classroom";
const CONTEXT_TYPE = "StudioRoom";

/** What `GET` answers with: the shared thread shape, and when the chat began. */
export type ClassroomThread = ThreadDetail & { createdAt: string };

export type ChatRefusal = { ok: false; status: number; error: string };

const refuse = (status: number, error: string): ChatRefusal => ({ ok: false, status, error });

/**
 * One answer for an unknown class, a stranger and a removed participant.
 * Any difference between them would let somebody probe which session ids are
 * real lessons — the same rule `join.ts` keeps for the classroom itself.
 */
const NOT_YOURS = refuse(404, "This class is not on your timetable.");
const NOT_SWITCHED_ON = refuse(503, "The class chat is not switched on yet. Hands and doubts still work.");

/** Files one person may post into a class chat in a minute. */
const ATTACHMENTS_PER_MINUTE = 5;

type Seat = {
  userId: string;
  role: string;
  invisible: boolean;
  removed: boolean;
  user: { id: string; firstName: string | null; lastName: string | null; email: string; avatarUrl: string | null };
};

type MessageRow = Prisma.MessageGetPayload<{ select: typeof MESSAGE_FIELDS }>;

/**
 * A room seat as a thread seat.
 *
 * An invisible observer becomes Phase 7's `observer`, still invisible. Those
 * are the role `sendRefusal` reads and the flag `visibleParticipants` filters
 * on, so the thread contract keeps them silent and unseen without a rule of
 * the classroom's own.
 */
export function threadSeat(seat: { role: string; invisible: boolean }): { role: string; invisible: boolean } {
  return seat.invisible ? { role: "observer", invisible: true } : { role: seat.role, invisible: false };
}

/** The roster as the thread contract's participants. A removed seat is not in the chat. */
function contractSeats(roster: readonly Seat[]) {
  return roster
    .filter((seat) => !seat.removed)
    .map((seat) => ({ ...seat, ...threadSeat(seat), leftAt: null }));
}

type Context = {
  ok: true;
  room: { id: string; status: string };
  roster: Seat[];
  me: Seat;
  thread: { id: string; kind: string; status: string; subject: string | null; createdAt: Date };
};

async function contextFor(sessionId: string, userId: string): Promise<Context | ChatRefusal> {
  try {
    const room = await prisma.studioRoom.findUnique({
      where: { sessionId },
      select: {
        id: true,
        status: true,
        session: { select: { subject: true } },
        participants: {
          select: { userId: true, role: true, invisible: true, removed: true, user: { select: PARTY } },
        },
      },
    });

    const me = room?.participants.find((seat) => seat.userId === userId);
    // `removed` and not `leftAt`: pressing Leave is not leaving the class, and
    // `decideJoin` lets that person straight back in.
    if (!room || !me || me.removed) return NOT_YOURS;
    // Waiting outside is not in the class: no reading or writing its chat.
    if (!(await admittedTo(room.id, me))) return NOT_YOURS;

    const thread = await threadFor(room.id, room.session.subject, room.participants);
    return { ok: true, room, roster: room.participants, me, thread };
  } catch (error) {
    if (isStudioNotMigrated(error)) return NOT_SWITCHED_ON;
    throw error;
  }
}

/** The room's thread, created if this is the first chat call of the class, with the roster seated. */
async function threadFor(roomId: string, subject: string, roster: readonly Seat[]) {
  const where = { kind: CLASSROOM_KIND, contextType: CONTEXT_TYPE, contextId: roomId };
  const select = { id: true, kind: true, status: true, subject: true, createdAt: true } as const;

  const thread =
    (await prisma.thread.findFirst({ where, orderBy: { createdAt: "asc" }, select })) ??
    (await prisma.$transaction(async (tx) => {
      /**
       * `Thread` has no unique key on its context, so there is nothing to
       * upsert against — and the tutor and the student opening the room in the
       * same second is the ordinary case, not a race. The lock makes the
       * second wait for the first and find its row, instead of both creating
       * one and splitting the lesson across two chats.
       */
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`classroom-thread:${roomId}`}))`;
      return (
        (await tx.thread.findFirst({ where, orderBy: { createdAt: "asc" }, select })) ??
        (await tx.thread.create({ data: { ...where, subject: `${subject} class`, status: "active" }, select }))
      );
    }));

  /**
   * The mirror. `skipDuplicates`, so a seat written once is never rewritten —
   * `lastReadAt` and `joinedAt` on it are that person's own record.
   *
   * Read first and written only when the roster has moved on from it. This
   * runs on every read of the chat, and the roster changes a handful of times
   * a lesson, so writing it every time was an insert per line per person.
   */
  const mirrored = new Map(
    (
      await prisma.threadParticipant.findMany({
        where: { threadId: thread.id },
        select: { userId: true, leftAt: true },
      })
    ).map((row) => [row.userId, row.leftAt]),
  );
  const seated = roster.filter((seat) => !seat.removed && !mirrored.has(seat.userId));
  if (seated.length > 0) {
    await prisma.threadParticipant.createMany({
      data: seated.map((seat) => ({ threadId: thread.id, userId: seat.userId, ...threadSeat(seat) })),
      skipDuplicates: true,
    });
  }
  const removed = roster
    .filter((seat) => seat.removed && mirrored.get(seat.userId) === null)
    .map((seat) => seat.userId);
  if (removed.length > 0) {
    await prisma.threadParticipant.updateMany({
      where: { threadId: thread.id, userId: { in: removed }, leftAt: null },
      data: { leftAt: new Date() },
    });
  }

  return thread;
}

/** A row as `ThreadView` draws it. An unsent message keeps its place and nothing else. */
function shapeMessage(row: MessageRow, viewerId: string): ThreadMessage {
  const gone = row.deletedAt !== null;
  return {
    id: row.id,
    senderId: row.senderId,
    body: gone ? "" : row.body,
    kind: row.kind as ThreadMessage["kind"],
    attachmentUrl: gone ? null : row.attachmentUrl,
    attachmentName: row.attachmentName,
    attachmentMime: row.attachmentMime,
    attachmentSize: row.attachmentSize,
    meta: gone ? null : (row.meta as ThreadMessage["meta"]),
    createdAt: row.createdAt.toISOString(),
    readAt: row.readAt?.toISOString() ?? null,
    deletedAt: row.deletedAt?.toISOString() ?? null,
    replyTo: row.replyTo
      ? {
          id: row.replyTo.id,
          body: row.replyTo.deletedAt ? "" : row.replyTo.body,
          kind: row.replyTo.kind,
          mine: row.replyTo.senderId === viewerId,
          deletedAt: row.replyTo.deletedAt?.toISOString() ?? null,
        }
      : null,
    mine: row.senderId === viewerId,
  };
}

/**
 * The people in the chat, as this viewer may see them.
 *
 * Filtered HERE rather than in the browser. `ThreadView` would hide an
 * invisible observer from a student's header either way, but a name in the
 * JSON is in the student's devtools whatever the header draws.
 */
async function participantsFor(roster: readonly Seat[], viewerId: string): Promise<ThreadParticipantView[]> {
  const shown = visibleParticipants(contractSeats(roster), { kind: "user", userId: viewerId });
  // The profile photo, not the login's Google picture — the rule every thread follows.
  const photos = await tutorPhotos(shown.filter((seat) => seat.role === "tutor").map((seat) => seat.userId));
  return shown.map((seat) => ({
    userId: seat.userId,
    role: seat.role,
    invisible: seat.invisible,
    leftAt: null,
    name: displayName(seat.user),
    avatarUrl: photos.get(seat.userId) ?? seat.user.avatarUrl,
    isSelf: seat.userId === viewerId,
  }));
}

/**
 * How far before its cursor an incremental read looks.
 *
 * A line is stamped when its transaction runs and becomes visible when it
 * commits, so a read can just miss one stamped a moment before its cursor.
 * Looking back half a minute catches it; the browser merges by id, so the
 * overlap costs a few repeated rows and nothing else.
 */
const SINCE_OVERLAP_MS = 30_000;

/**
 * The class thread for one viewer, and how many lines this read marked read.
 *
 * `markRead` is the browser saying the chat is actually on screen. The panel
 * stays mounted behind other rails so no line is missed, and a tick that
 * turned double while the student was looking at a poll would be a receipt
 * for something nobody read.
 *
 * `since` is the `cursor` an earlier read returned. With it only the lines
 * sent, read or unsent after it come back — every browser in the room reads
 * on every line, and each read used to carry the whole transcript.
 */
export async function loadClassroomChat(
  sessionId: string,
  userId: string,
  options: { markRead: boolean; since?: Date | null },
): Promise<{ ok: true; thread: ClassroomThread; marked: number; cursor: string } | ChatRefusal> {
  // Taken before anything is read, so the next read starts where this one did.
  const cursor = new Date();
  const context = await contextFor(sessionId, userId);
  if (!context.ok) return context;
  const { me, roster, thread } = context;

  /**
   * An invisible observer never marks anything read. A tick turning double
   * while both people in the lesson were busy would tell them a third person
   * was reading — the one thing an observer must not announce.
   */
  const marked =
    options.markRead && !me.invisible
      ? (
          await prisma.message.updateMany({
            where: { threadId: thread.id, readAt: null, NOT: { senderId: userId } },
            data: { readAt: new Date() },
          })
        ).count
      : 0;

  // Newest first with a ceiling, then put back in order: `asc` with a `take`
  // reads the OLDEST rows and drops the end of a long lesson.
  const after = options.since ? new Date(options.since.getTime() - SINCE_OVERLAP_MS) : null;
  const rows = await prisma.message.findMany({
    where: after
      ? {
          threadId: thread.id,
          OR: [{ createdAt: { gt: after } }, { readAt: { gt: after } }, { deletedAt: { gt: after } }],
        }
      : { threadId: thread.id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 500,
    select: MESSAGE_FIELDS,
  });

  return {
    ok: true,
    marked,
    cursor: cursor.toISOString(),
    thread: {
      id: thread.id,
      kind: thread.kind,
      subject: thread.subject,
      status: thread.status,
      permanent: false,
      createdAt: thread.createdAt.toISOString(),
      participants: await participantsFor(roster, userId),
      messages: rows.reverse().map((row) => shapeMessage(row, userId)),
    },
  };
}

/** Post a line, a photo, a file or a voice note into the class thread. */
export async function postClassroomMessage(
  sessionId: string,
  userId: string,
  input: { body: string; file?: File | null; replyToId?: string | null },
): Promise<{ ok: true; message: ThreadMessage } | ChatRefusal> {
  const body = input.body.trim().slice(0, MESSAGE_MAX);
  const file = input.file ?? null;
  if (!body && !file) return refuse(400, "Write a message first.");

  // Checked before anything is read or stored, so a refused file costs nothing.
  if (file) {
    if (file.size <= 0) return refuse(400, "That file is empty.");
    if (file.size > ATTACHMENT_MAX_BYTES) {
      return refuse(413, `Files must be under ${Math.round(ATTACHMENT_MAX_BYTES / (1024 * 1024))} MB.`);
    }
    // The tutoring chat's own list, imported: a copy that fell behind would be a hole.
    if (!ATTACHMENT_EXT.test(file.name)) return refuse(415, "That file type cannot be sent here.");
  }

  const context = await contextFor(sessionId, userId);
  if (!context.ok) return context;
  const { room, roster, me, thread } = context;

  // The room's word for it, not the thread's: every other panel in the
  // classroom already obeys `status`, and the chat must not outlive them.
  if (room.status === "ended") return refuse(409, "This class has ended, so its chat is closed.");

  const refusal = sendRefusal(thread, contractSeats(roster), { kind: "user", userId });
  if (refusal) return refuse(403, SEND_REFUSAL_MESSAGES[refusal]);

  // A person who blocked the sender must not receive their chat in class
  // either. Removed seats are out of the chat already, so they do not count.
  const blocked = await blockRefusalAmong(
    userId,
    roster.filter((seat) => !seat.removed).map((seat) => seat.userId),
  );
  if (blocked) return refuse(403, blocked.error);

  // Only a message from this same thread may be quoted. An id from somebody
  // else's conversation would put its words into this one.
  const replyToId = input.replyToId
    ? ((await prisma.message.findFirst({ where: { id: input.replyToId, threadId: thread.id }, select: { id: true } }))
        ?.id ?? null)
    : null;

  let attachment: { kind: string; url: string; name: string; mime: string; size: number } | null = null;
  if (file) {
    /**
     * A ceiling per sender, checked before anything is stored. Each file can
     * be megabytes on the upload disk or the media quota, and a seat in one
     * class was all a loop of them needed.
     */
    const recent = await prisma.message.findMany({
      where: {
        threadId: thread.id,
        senderId: userId,
        attachmentUrl: { not: null },
        createdAt: { gt: new Date(Date.now() - 60_000) },
      },
      select: { id: true },
      take: ATTACHMENTS_PER_MINUTE,
    });
    if (recent.length >= ATTACHMENTS_PER_MINUTE) {
      return refuse(429, "That is a lot of files at once. Wait a minute, then send the rest.");
    }

    const stored = await storeUpload(file, `chat/${thread.id}`).catch(() => null);
    if (!stored) return refuse(502, "Upload failed. Please try again.");
    attachment = {
      kind: IMAGE_MIME.test(file.type) ? "image" : AUDIO_MIME.test(file.type) ? "audio" : "file",
      url: stored.url,
      name: file.name || "attachment",
      mime: file.type || "application/octet-stream",
      size: file.size,
    };
  }

  /**
   * The message, the thread's clock and the evidence, together or not at all.
   * A message with no `chat` event is a line the lesson record cannot show;
   * an event with no message is a line in the record nobody saw.
   */
  const created = await prisma.$transaction(async (tx) => {
    const message = await tx.message.create({
      data: {
        threadId: thread.id,
        // Null, and allowed to be: there is no `Conversation` behind a class.
        conversationId: null,
        senderId: userId,
        body,
        kind: attachment?.kind ?? "text",
        attachmentUrl: attachment?.url ?? null,
        attachmentName: attachment?.name ?? null,
        attachmentMime: attachment?.mime ?? null,
        attachmentSize: attachment?.size ?? null,
        replyToId,
      },
      select: MESSAGE_FIELDS,
    });

    await tx.thread.update({ where: { id: thread.id }, data: { lastMessageAt: message.createdAt } });

    await tx.studioEvent.create({
      data: {
        roomId: room.id,
        actorUserId: userId,
        kind: "chat",
        payload: {
          text: body,
          role: me.role,
          messageId: message.id,
          ...(attachment
            ? { attachment: { url: attachment.url, name: attachment.name, mime: attachment.mime, size: attachment.size } }
            : {}),
        },
      },
    });

    return message;
  });

  return { ok: true, message: shapeMessage(created, userId) };
}

/** Unsend one of your own lines in this class. */
export async function unsendClassroomMessage(
  sessionId: string,
  userId: string,
  messageId: string,
): Promise<{ ok: true } | ChatRefusal> {
  const context = await contextFor(sessionId, userId);
  if (!context.ok) return context;

  const own = messageId
    ? await prisma.message.findFirst({
        where: { id: messageId, threadId: context.thread.id, senderId: userId },
        select: { id: true },
      })
    : null;
  if (!own) return refuse(403, "You can only delete your own messages.");

  /**
   * The shared unsend, so a class line is blanked exactly as any other
   * thread's is. The `chat` event beside it is deliberately left alone: that
   * row is the lesson record, and a record its author can edit is not one.
   */
  const result = await deleteMessage(userId, own.id);
  // `error` is optional on the result type; a blank refusal reads as a broken page.
  if ("error" in result) return refuse(403, result.error ?? "We could not delete that message.");
  return { ok: true };
}
