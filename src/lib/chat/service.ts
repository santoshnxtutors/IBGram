/**
 * Student <-> tutor messaging.
 *
 * A thread opens when a demo is confirmed and becomes `permanent` once the
 * student pays for that tutor. A tutor can also start one with any student they
 * teach, and can close a thread; a permanent one can be reopened by the tutor
 * but never silently disappears.
 *
 * A message is text, an attachment (image / file / voice note) or a class card
 * that opens the IB Gram Studio.
 */
import { Prisma } from "@prisma/client";
import { after } from "next/server";
import { prisma } from "@/lib/db";
import {
  LIST_MAX,
  MESSAGE_FIELDS,
  PARTY,
  displayName,
  partyFor,
  messagePage,
  previewOf,
  shapeMessage,
  threadTails,
  tutorPhotos,
  type PageCursor,
} from "@/lib/chat/shape";
import { markSeen, presenceOf } from "@/lib/chat/presence";
import { normaliseImageUrl } from "@/lib/media-url";
import { sendTemplatedEmail } from "@/lib/email-templates/send";
import { dispatchEvent } from "@/lib/notifications/event";
import { ensureStudioRoom } from "@/lib/studio/provision";
import { UploadTooLargeError, writeUpload, type Upload } from "@/lib/uploads";
import { blockRefusal } from "@/lib/chat/safety";
import { ACCEPTED_DEMO_STATUSES, tutorHasStudent } from "@/lib/tutor/relationship";
import { ATTACHMENT_EXT, AUDIO_MIME, IMAGE_MIME } from "@/lib/chat/attachments";
import {
  mirrorConversation,
  mirrorMessage,
  mirrorStatus,
  threadsAreAuthoritative,
  threadsTableReady,
} from "@/lib/threads/dual-write";
import { nudge } from "@/lib/threads/hub";
import {
  broadcastsFor,
  byActivity,
  getBroadcastForUser,
  getThreadForUser,
  listThreadsForUser,
} from "@/lib/threads/reads";

// Re-exported: `@/lib/razorpay` and the accounts-link route import it from here.
export { displayName } from "@/lib/chat/shape";

export const MESSAGE_MAX = 4000;
export const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024; // 25 MB

export type MessageKind = "text" | "image" | "file" | "audio" | "meet" | "system";


/**
 * Opens the thread if it doesn't exist. `permanent` only ever flips on.
 *
 * Pass `inTx` to run inside the caller's transaction, so the admin pairing's
 * audit row commits or rolls back with the pairing itself.
 */
export async function openConversation(
  studentId: string,
  tutorId: string,
  permanent = false,
  inTx?: Prisma.TransactionClient,
) {
  // Phase 7 dual-write. Checked before the transaction, and cached for the
  // life of the process, so this costs nothing per call once warm.
  const mirror = await threadsTableReady();

  const open = async (tx: Prisma.TransactionClient) => {
    const conversation = await tx.conversation.upsert({
      where: { studentId_tutorId: { studentId, tutorId } },
      create: { studentId, tutorId, permanent, status: "active" },
      update: permanent ? { permanent: true, status: "active" } : {},
    });

    // In the same transaction, so there is no window in which a conversation
    // exists without its thread. See the long comment in dual-write.ts for why
    // this is not best-effort: a swallowed mirror failure produces drift that
    // nobody sees until the nightly verifier, and the migration's gate is zero
    // drift for seven consecutive days.
    if (mirror) await mirrorConversation(tx, conversation);

    return conversation;
  };
  return inTx ? open(inTx) : prisma.$transaction(open);
}

/** Threads the viewer is part of, newest activity first, with unread counts. */
export async function listConversations(userId: string) {
  /**
   * Step 4 of the §5.4 migration: serve this from `Thread` instead.
   *
   * One branch, at the top, delegating to a module that does not touch
   * `Conversation` — so the rollback really is the single config value the
   * plan promises, and the code below is the same code that was working
   * before the flip rather than something edited since.
   *
   * `listThreadsForUser` returns support threads too, so the merge further
   * down is not reached in thread mode: in the new model both kinds are rows
   * in one table and one ordering covers them.
   */
  if (await threadsAreAuthoritative()) return listThreadsForUser(userId);

  // The newest LIST_MAX threads, and their previews and counts from `threadTails`:
  // a nested messages include here read every message of every thread.
  const rows = await prisma.conversation.findMany({
    where: { OR: [{ studentId: userId }, { tutorId: userId }] },
    orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
    take: LIST_MAX,
    include: { student: { select: PARTY }, tutor: { select: PARTY } },
  });

  // A closed thread stays visible to the tutor who closed it, not to the student.
  const visible = rows.filter((c) => c.status === "active" || c.tutorId === userId);
  const [photos, tails] = await Promise.all([
    tutorPhotos(visible.map((c) => c.tutorId)),
    threadTails(
      "conversationId",
      visible.map((c) => c.id),
      userId,
    ),
  ]);

  const conversations = visible.map((c) => {
    const viewerRole = c.tutorId === userId ? "tutor" : "student";
    const other = viewerRole === "tutor" ? c.student : c.tutor;
    const { last, unread } = tails.get(c.id) ?? { last: undefined, unread: 0 };
    return {
      id: c.id,
      viewerRole,
      status: c.status,
      permanent: c.permanent,
      lastMessageAt: c.lastMessageAt,
      unread,
      other: {
        id: other.id,
        ...partyFor(viewerRole, other),
        avatarUrl: (viewerRole === "student" ? photos.get(c.tutorId) : null) ?? other.avatarUrl,
      },
      preview: previewOf(last),
      previewMine: last ? last.senderId === userId : false,
    };
  });

  /**
   * Support threads, merged into the same list.
   *
   * Without this the "Message operations" button was a dead end. It created a
   * `kind: "support"` thread, told the user "Operations has your request and
   * will reply in this conversation" — and then there was no conversation to
   * open, because this function reads `Conversation` and a support thread has
   * none. The reply was written into a thread the user had no URL for and no
   * row in any list pointing at it. Operations answered into a void.
   *
   * Read directly from `Thread` rather than waiting for the §5.4 read flip:
   * support threads were never in the old model, so there is nothing to flip.
   * The migration's staged read-over applies to the tutoring threads that were
   * mirrored from `Conversation`, and this is a separate population.
   *
   * Best-effort: if the Phase 7 tables are not present on this environment,
   * the tutoring list above is still correct and must still render. A support
   * feature that is not switched on yet must not take messaging down with it.
   */
  const support = await supportThreadsFor(userId).catch(() => []);

  // Announcements sent to this user, read-only. Like support they were never in
  // `Conversation`; unlike it, a missing table is checked for rather than caught.
  const broadcasts = (await threadsTableReady()) ? await broadcastsFor(userId) : [];

  // One list, newest activity first — the same ordering the query above uses,
  // applied across every source so a support thread cannot be stranded at the
  // bottom regardless of how recently operations replied.
  return [...conversations, ...support, ...broadcasts].sort(byActivity);
}

/**
 * The viewer's own support threads, shaped exactly like a conversation row.
 *
 * Same shape on purpose: the dashboard renders one list, and giving support a
 * second shape would mean a second code path through every component that
 * touches a thread summary.
 */
async function supportThreadsFor(userId: string) {
  const rows = await prisma.thread.findMany({
    where: {
      kind: "support",
      participants: { some: { userId, leftAt: null } },
    },
    orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
    take: LIST_MAX,
    select: { id: true, subject: true, status: true, lastMessageAt: true, createdAt: true },
  });
  const tails = await threadTails(
    "threadId",
    rows.map((thread) => thread.id),
    userId,
  );

  return rows.map((thread) => {
    const { last, unread } = tails.get(thread.id) ?? { last: undefined, unread: 0 };
    return {
      id: thread.id,
      // The dashboard uses this to decide which side of the bubble a message
      // sits on and whether it may close the thread. A support thread belongs
      // to the user, who is never the tutor in it.
      viewerRole: "student" as const,
      status: thread.status,
      // A support thread is not a paid relationship, so "permanent" — which
      // means "survives demo cancellation" — has no meaning here.
      permanent: false,
      lastMessageAt: thread.lastMessageAt ?? thread.createdAt,
      unread,
      other: {
        id: "operations",
        name: "IB Gram operations",
        email: "",
        avatarUrl: null,
      },
      preview: previewOf(last) ?? thread.subject,
      previewMine: last ? last.senderId === userId : false,
      /** Lets the dashboard label it, rather than showing it as a tutor chat. */
      kind: "support" as const,
    };
  });
}

/**
 * Thread detail: the newest page of messages, or the page `cursor` asks for.
 * Counts as the viewer being present in the thread. Writes nothing — reading
 * is marked by `markRead`.
 */
export async function getConversation(userId: string, id: string, cursor: PageCursor = {}) {
  // Step 4. See `listConversations` above for why this is one branch and not
  // a rewrite of the function below it.
  if (await threadsAreAuthoritative()) return getThreadForUser(userId, id, cursor);

  const convo = await prisma.conversation.findUnique({
    where: { id },
    include: { student: { select: PARTY }, tutor: { select: PARTY } },
  });

  /**
   * No conversation with that id — it may be a support thread.
   *
   * Support threads have no `Conversation` row at all, so without this branch
   * the id returned by "Message operations" resolved to nothing and the user
   * got a 404 on a thread they had just been told to expect a reply in. They
   * could see it in their list (see `supportThreadsFor`) and not open it,
   * which is arguably worse than it not appearing.
   *
   * Tried second, not first: every existing caller passes a conversation id,
   * and that path must not pay an extra query.
   */
  if (!convo) {
    return (
      (await getSupportThread(userId, id, cursor)) ??
      ((await threadsTableReady()) ? await getBroadcastForUser(userId, id, cursor) : null)
    );
  }

  if (convo.studentId !== userId && convo.tutorId !== userId) return null;

  markSeen(userId, id);

  // `firstUnreadId` is the first of the other side's messages still unread —
  // the client draws its "new messages" line above it.
  const page = await messagePage({ conversationId: id }, userId, cursor);

  const viewerRole = convo.tutorId === userId ? "tutor" : "student";
  const other = viewerRole === "tutor" ? convo.student : convo.tutor;
  const photo = viewerRole === "student" ? (await tutorPhotos([convo.tutorId])).get(convo.tutorId) : null;
  return {
    id: convo.id,
    viewerRole,
    status: convo.status,
    permanent: convo.permanent,
    firstUnreadId: page.firstUnreadId,
    hasOlder: page.hasOlder,
    other: {
      id: other.id,
      ...partyFor(viewerRole, other),
      avatarUrl: photo ?? other.avatarUrl,
      ...presenceOf(other.id, id),
    },
    messages: page.messages,
  };
}

/**
 * A support thread the viewer is in, shaped exactly like a conversation.
 *
 * Same return shape as `getConversation` so the dashboard needs no second code
 * path: one component renders a tutoring thread and a support thread without
 * knowing which it has.
 *
 * Authorisation is the participant row, not a conversation's student/tutor
 * columns — a support thread has neither. The `leftAt: null` is part of it: a
 * user who left must not be able to reopen the transcript by keeping the URL.
 */
async function getSupportThread(userId: string, id: string, cursor: PageCursor) {
  const thread = await prisma.thread
    .findFirst({
      where: {
        id,
        kind: "support",
        participants: { some: { userId, leftAt: null } },
      },
      select: { id: true, subject: true, status: true },
    })
    .catch(() => null);

  if (!thread) return null;

  markSeen(userId, id);

  const page = await messagePage({ threadId: id }, userId, cursor);

  return {
    id: thread.id,
    // The user is never "the tutor" in a support thread, whatever their
    // account type: this decides which side a bubble sits on and who may
    // close the thread.
    viewerRole: "student" as const,
    status: thread.status,
    permanent: false,
    firstUnreadId: page.firstUnreadId,
    hasOlder: page.hasOlder,
    other: {
      id: "operations",
      name: "IB Gram operations",
      // Deliberately blank. The contact panel would otherwise offer a mailto:
      // to a staff member's personal address, and support is a queue, not a
      // person — whoever picks it up next is not whoever replied last.
      email: "",
      avatarUrl: null,
      online: false,
      typing: false,
    },
    messages: page.messages,
  };
}

/** The kinds of thread a dashboard user reads. */
const USER_KINDS = ["tutoring", "support", "broadcast"];

/**
 * Marks the other side's messages in a thread read, for this viewer.
 *
 * Its own POST. It used to ride on the thread GET, so every five-second poll
 * ran an UPDATE across the whole thread; now it runs when the page has shown
 * the viewer a message from the other side. False when the viewer is not in
 * the thread, which is also the answer for no such thread.
 */
export async function markRead(userId: string, id: string): Promise<boolean> {
  const convo = await prisma.conversation.findFirst({
    where: { id, OR: [{ studentId: userId }, { tutorId: userId }] },
    select: { id: true },
  });
  // Otherwise a thread id: a support thread, or any thread once reads come from `Thread`.
  const seat =
    !convo && (await threadsTableReady())
      ? await prisma.threadParticipant.findFirst({
          where: { threadId: id, userId, leftAt: null, thread: { kind: { in: USER_KINDS } } },
          select: { id: true, thread: { select: { kind: true } } },
        })
      : null;
  if (!convo && !seat) return false;

  if (seat?.thread.kind === "broadcast") {
    // The recipient's own seat. Every recipient shares the one message, so its
    // `readAt` would read it for all of them; and the sender's read count is
    // counted off these seats.
    await prisma.threadParticipant.update({ where: { id: seat.id }, data: { lastReadAt: new Date() } });
    return true;
  }

  markSeen(userId, id);
  const { count } = await prisma.message.updateMany({
    where: { ...(convo ? { conversationId: id } : { threadId: id }), readAt: null, NOT: { senderId: userId } },
    data: { readAt: new Date() },
  });
  // The sender sees the receipt now, rather than on their page's next slow refresh.
  if (count > 0) nudge([id], userId);
  return true;
}

/** Unsend: the sender blanks their own message. The row stays for thread order. */
export async function deleteMessage(userId: string, messageId: string) {
  const message = await prisma.message.findUnique({
    where: { id: messageId },
    select: { id: true, senderId: true, conversationId: true, threadId: true, deletedAt: true },
  });
  if (!message || message.senderId !== userId) return { error: "You can only delete your own messages." as const };
  if (message.deletedAt) return { ok: true as const };

  await prisma.message.update({
    where: { id: messageId },
    data: { deletedAt: new Date(), body: "", attachmentUrl: null, attachmentName: null, attachmentMime: null, attachmentSize: null, meta: Prisma.DbNull },
  });
  // The other side sees it go now, rather than on their page's next slow refresh.
  nudge([message.conversationId, message.threadId], userId);
  return { ok: true as const };
}

type Attachment = {
  kind: MessageKind;
  url: string;
  name: string;
  mime: string;
  size: number;
};

/** The participant row plus both parties, or an error for the caller to return. */
async function participantConversation(userId: string, conversationId: string) {
  const convo = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: { student: { select: PARTY }, tutor: { select: PARTY } },
  });
  if (!convo || (convo.studentId !== userId && convo.tutorId !== userId)) return { error: "NOT_FOUND" as const };
  if (convo.status !== "active") return { error: "This conversation is closed." as const };

  /**
   * A block is enforced HERE, because every way of writing into a conversation
   * passes through this function: text, attachments, and the class cards a
   * tutor posts. Checking text alone would still let a blocked tutor post a
   * class into the child's chat.
   *
   * Until this line existed, the report flow told a child "Reported and
   * blocked. The tutor can no longer message you here" — and the tutor could.
   * A safety promise the code does not keep is worse than no promise, because
   * the child stops being careful.
   *
   * The refusal is deliberately vague ("could not be delivered"): a blocked
   * person is not told they were blocked, which is how a block turns into a
   * confrontation.
   */
  const blocked = await blockRefusal(userId, convo);
  if (blocked) return blocked;

  return { convo };
}

/**
 * A reply typed into the chat composer on a support thread. No `Conversation`
 * sits behind one, so the message hangs off the thread and is queued for
 * operations the same way the support panel's messages are. Text only: chat
 * files are authorised by conversation.
 */
async function postSupportFollowUp(userId: string, threadId: string, body: string) {
  if (!(await threadsTableReady())) return { error: "NOT_FOUND" as const };
  const thread = await prisma.thread.findFirst({
    where: { id: threadId, kind: "support", participants: { some: { userId, leftAt: null } } },
    select: { status: true },
  });
  if (!thread) return { error: "NOT_FOUND" as const };
  if (thread.status !== "active") return { error: "This conversation is closed." as const };

  const message = await prisma.$transaction(async (tx) => {
    const created = await tx.message.create({
      data: { threadId, conversationId: null, senderId: userId, body, kind: "text" },
      select: MESSAGE_FIELDS,
    });
    await tx.thread.update({ where: { id: threadId }, data: { lastMessageAt: created.createdAt } });
    return created;
  });

  const writer = await prisma.user.findUnique({ where: { id: userId }, select: { accountType: true } });
  const { routeSupportMessage } = await import("@/lib/support/routing");
  await routeSupportMessage({
    threadId,
    writer: { id: userId, role: writer?.accountType === "tutor" ? "tutor" : "student" },
    body,
  });
  nudge([threadId], userId);

  return { message: shapeMessage(message, userId) };
}

/**
 * Posts a message and emails the other party. `attachment` carries media;
 * `meta` carries a Meet card. Returns an error string if not allowed.
 */
export async function postMessage(
  userId: string,
  conversationId: string,
  rawBody: string,
  extra?: { attachment?: Attachment; kind?: MessageKind; meta?: Record<string, unknown>; replyToId?: string | null },
) {
  const body = rawBody.trim().slice(0, MESSAGE_MAX);
  if (!body && !extra?.attachment && !extra?.meta) return { error: "Message cannot be empty." as const };

  const found = await participantConversation(userId, conversationId);
  if ("error" in found) {
    // Not a Conversation: it may be this person's support thread, which has none.
    if (found.error !== "NOT_FOUND" || extra?.attachment || extra?.meta) return found;
    return postSupportFollowUp(userId, conversationId, body);
  }
  const { convo } = found;

  // Only quote a message from this same thread.
  const replyToId = extra?.replyToId
    ? (await prisma.message.findFirst({ where: { id: extra.replyToId, conversationId }, select: { id: true } }))?.id ?? null
    : null;

  const mirror = await threadsTableReady();

  /**
   * One transaction for the message, the conversation's clock and the Phase 7
   * mirror.
   *
   * The create and the clock update used to be two separate statements. A
   * crash between them left `lastMessageAt` stale, which shows up as a thread
   * that has a new message in it but does not move to the top of the list —
   * and then as "my message did not send" from a student who can see it
   * perfectly well once they open the thread.
   */
  const message = await prisma.$transaction(async (tx) => {
    const created = await tx.message.create({
      data: {
        conversationId,
        senderId: userId,
        body,
        kind: extra?.attachment?.kind ?? extra?.kind ?? "text",
        attachmentUrl: extra?.attachment?.url ?? null,
        attachmentName: extra?.attachment?.name ?? null,
        attachmentMime: extra?.attachment?.mime ?? null,
        attachmentSize: extra?.attachment?.size ?? null,
        // Prisma's Json input type does not accept Record<string, unknown> directly, and
        // omitting the key leaves the column untouched rather than writing JSON null.
        ...(extra?.meta ? { meta: extra.meta as Prisma.InputJsonValue } : {}),
        replyToId,
      },
      select: MESSAGE_FIELDS,
    });

    await tx.conversation.update({
      where: { id: conversationId },
      data: { lastMessageAt: created.createdAt },
    });

    if (mirror) {
      await mirrorMessage(tx, {
        conversationId,
        messageId: created.id,
        createdAt: created.createdAt,
      });
    }

    return created;
  });

  const senderIsTutor = convo.tutorId === userId;
  emailRecipient({
    conversationId,
    senderIsTutor,
    sender: senderIsTutor ? convo.tutor : convo.student,
    recipient: senderIsTutor ? convo.student : convo.tutor,
    preview: previewOf(message) ?? "",
  });
  const recipientId = senderIsTutor ? convo.studentId : convo.tutorId;
  dispatchEvent({
    type: "message.first",
    subjectType: "Message",
    subjectId: message.id,
    payload: { userIds: [userId, recipientId] },
  }).catch(() => {});

  return { message: shapeMessage(message, userId) };
}

/**
 * How long one chat email covers a thread for its recipient.
 *
 * ponytail: remembered per process, so each Next instance may send one; a
 * column on the participant row if that ever matters.
 */
const CHAT_EMAIL_QUIET_MS = 15 * 60_000;
const lastChatEmail = new Map<string, number>();

/** After the response inside a request (a route or an action); straight away anywhere else (a script, a test). */
function later(task: () => Promise<unknown>) {
  const run = () => task().catch((error: unknown) => console.error("[chat] email:", error));
  try {
    after(run);
  } catch {
    void run();
  }
}

type Party = { id: string; firstName: string | null; lastName: string | null; email: string };

/**
 * Tell the other side by email that a message is waiting — at most once per
 * thread per quiet period, never while they are reading the thread, and
 * after the response has gone.
 *
 * It used to send on every message, inside the request: eight statements and
 * an SES round trip before the sender saw their message land, and enough
 * volume at a few hundred chatting families to fill the hourly cap that
 * receipts are also counted against.
 *
 * Through the guard, not the raw transport: the kill switch, the suppression
 * list and the per-recipient ceilings still apply, and the `OutboundMessage`
 * row still records it. `message.first` is NOT transactional: a chat
 * notification is a nudge, and is the first thing to give way.
 */
function emailRecipient(input: {
  conversationId: string;
  senderIsTutor: boolean;
  sender: Party;
  recipient: Party;
  preview: string;
}) {
  const { conversationId, senderIsTutor, sender, recipient } = input;
  // In the thread right now (its stream or a load in the last 30 s): they have seen it.
  if (presenceOf(recipient.id, conversationId).online) return;

  const key = `${recipient.id}:${conversationId}`;
  const now = Date.now();
  if (now - (lastChatEmail.get(key) ?? 0) < CHAT_EMAIL_QUIET_MS) return;
  // Re-inserted so the map's order is age order, and the oldest is the one let go.
  lastChatEmail.delete(key);
  lastChatEmail.set(key, now);
  if (lastChatEmail.size > 10_000) lastChatEmail.delete(lastChatEmail.keys().next().value!);

  const base = (process.env.NEXT_PUBLIC_SITE_URL || "https://www.ibgram.com").replace(/\/$/, "");
  later(() =>
    sendTemplatedEmail({
      eventType: "message.first",
      templateKey: "message.new",
      to: recipient.email,
      variables: {
        recipientName: displayName(recipient),
        // A tutor's inbox never learns a nameless student's address either.
        senderName: partyFor(senderIsTutor ? "student" : "tutor", sender).name,
        senderRole: senderIsTutor ? "tutor" : "student",
        preview: input.preview,
        threadUrl: `${base}${senderIsTutor ? "/student" : "/tutor"}/messages/?c=${conversationId}`,
      },
    }),
  );
}

/**
 * Uploads a chat attachment and posts it as a message in one call.
 *
 * `file` is a File or a request body still arriving: either way it is written
 * to disk as it is read, never held whole, and the size limit is enforced on
 * the bytes rather than on what the client claimed.
 */
export async function postAttachment(userId: string, conversationId: string, file: Upload, caption: string, replyToId?: string | null) {
  const tooLarge = { error: `Files must be under ${Math.round(ATTACHMENT_MAX_BYTES / (1024 * 1024))} MB.` as const };
  if (!file || !(file.size > 0)) return { error: "No file was uploaded." as const };
  if (file.size > ATTACHMENT_MAX_BYTES) return tooLarge;
  // Photos, clips and documents only: `@/lib/chat/attachments` says why it is an allow-list.
  if (!ATTACHMENT_EXT.test(file.name)) return { error: "That file type cannot be sent here." as const };

  const found = await participantConversation(userId, conversationId);
  if ("error" in found) return found;

  // Private disk, never Cloudinary: a chat file is for the people in the chat, and /api/media checks that.
  const stored = await writeUpload(file.stream(), `chat/${conversationId}`, file.name, ATTACHMENT_MAX_BYTES).catch(
    (error: unknown) => (error instanceof UploadTooLargeError ? ("too-large" as const) : null),
  );
  if (stored === "too-large") return tooLarge;
  if (!stored) return { error: "Upload failed. Please try again." as const };

  const kind: MessageKind = IMAGE_MIME.test(file.type) ? "image" : AUDIO_MIME.test(file.type) ? "audio" : "file";
  return postMessage(userId, conversationId, caption, {
    attachment: { kind, url: stored.url, name: file.name || "attachment", mime: file.type || "application/octet-stream", size: stored.size },
    replyToId,
  });
}

/**
 * Tutor only: mints a Google Meet for this thread and posts it as a card.
 * Falls back to an error when Google is not connected — nothing is posted then.
 */
export async function startClass(
  userId: string,
  conversationId: string,
  input: { startsAt?: string | null; minutes?: number; note?: string; subject?: string },
) {
  const found = await participantConversation(userId, conversationId);
  if ("error" in found) return found;
  const { convo } = found;
  if (convo.tutorId !== userId) return { error: "Only the tutor can start a class." as const };

  const startsAt = input.startsAt ? new Date(input.startsAt) : new Date(Date.now() + 60_000);
  if (Number.isNaN(startsAt.getTime())) return { error: "That date and time is not valid." as const };
  const minutes = Math.min(240, Math.max(15, Number(input.minutes) || 60));

  const subject = (input.subject ?? "").trim().slice(0, 80);
  if (!subject) return { error: "Say which subject this class is." as const };

  /**
   * `Conversation.tutorId` is a **User** id; `TeachingSession.tutorId` is a
   * **Tutor** id. They are different tables and the names do not say so, which
   * is exactly the kind of mismatch that writes a row pointing at nothing.
   */
  const tutor = await prisma.tutor.findFirst({
    where: { userId, deletedAt: null },
    select: { id: true },
  });
  if (!tutor) return { error: "Your tutor profile is not set up yet." as const };

  // A class lands on the student's timetable and opens a room, so it needs an
  // accepted match first — a thread on its own is not one (`tutorHasStudent`).
  if (!(await tutorHasStudent({ id: tutor.id, userId }, convo.studentId))) {
    return {
      error: "You can schedule a class once this student has booked you — a confirmed demo, a package or a booked proposal." as const,
    };
  }

  const session = await prisma.teachingSession.create({
    data: {
      tutorId: tutor.id,
      studentId: convo.studentId,
      subject,
      scheduledAt: startsAt,
      durationMinutes: minutes,
      mode: "online",
      status: "scheduled",
      createdById: userId,
    },
    select: { id: true },
  });

  /**
   * Provisioned now rather than on first join.
   *
   * `joinStudio` refuses when there is no `StudioRoom`, so a class posted into
   * the chat and opened by the student before the tutor arrives would be
   * refused for the person who is on time. Creating the room with the class
   * costs one insert and removes that race.
   *
   * A failure here is not fatal: the class is already real and on both
   * timetables, and `ensureStudioRoom` runs again at join. It must not take
   * the message down with it.
   */
  await ensureStudioRoom(session.id).catch(() => undefined);

  return postMessage(userId, conversationId, input.note?.trim() ?? "", {
    kind: "meet",
    meta: {
      // A path, not a URL. The classroom is ours now — see the note on the
      // card renderer about telling an internal class from a legacy Meet link.
      link: `/studio/${session.id}/`,
      startsAt: startsAt.toISOString(),
      minutes,
      sessionId: session.id,
      subject,
    },
  });
}

/** Tutors only: close or reopen a thread. */
export async function setConversationStatus(userId: string, id: string, status: "active" | "closed") {
  const convo = await prisma.conversation.findUnique({ where: { id }, select: { tutorId: true } });
  if (!convo || convo.tutorId !== userId) return null;

  const mirror = await threadsTableReady();

  return prisma.$transaction(async (tx) => {
    const updated = await tx.conversation.update({
      where: { id },
      data: { status },
      select: { id: true, status: true },
    });
    if (mirror) await mirrorStatus(tx, id, status);
    return updated;
  });
}

/**
 * Students a tutor can start a chat with: everyone they teach or have taught,
 * everyone who has booked a demo with them, and everyone they already have a
 * (possibly closed) thread with.
 *
 * Not demos alone. An admin assignment or a sold package reaches the tutor as a
 * `TuitionPackage`, and the chat opened beside it is best-effort — skipped
 * outright while the tutor has no login — so a demo-only list hid exactly the
 * students paying for lessons. Checkout opens a thread and writes no package,
 * which is why threads are a source here and not only the lookup behind "Open".
 *
 * Two id spaces: `DemoBooking.tutorId` and `Conversation.tutorId` are User ids,
 * `TuitionPackage.tutorId` and `TeachingSession.tutorId` are Tutor ids. The
 * Tutor-keyed reads filter through the `tutor` relation, so a login id is never
 * compared with a Tutor id — a mistake that type-checks and matches nothing.
 */
export async function listTutorContacts(tutorUserId: string) {
  // The same Tutor lookup `startClass` makes: a soft-deleted profile has no roster.
  const ownTutor = { userId: tutorUserId, deletedAt: null };

  const [packages, sessions, bookings, threads] = await Promise.all([
    prisma.tuitionPackage.findMany({
      where: { tutor: ownTutor, studentId: { not: null } },
      orderBy: { createdAt: "desc" },
      select: { subject: true, student: { select: PARTY } },
    }),
    // ponytail: without Prisma's nativeDistinct preview this de-duplicates in
    // memory, reading every class the tutor has had; group by studentId once a
    // tutor's history runs into the thousands.
    prisma.teachingSession.findMany({
      where: { tutor: ownTutor, studentId: { not: null } },
      orderBy: { scheduledAt: "desc" },
      distinct: ["studentId"],
      select: { studentId: true, subject: true, student: { select: PARTY } },
    }),
    // Accepted demos only: a request the tutor has not answered is not yet a
    // student of theirs, and `startConversationAsTutor` would refuse it.
    prisma.demoBooking.findMany({
      where: { tutorId: tutorUserId, status: { in: [...ACCEPTED_DEMO_STATUSES] } },
      orderBy: { scheduledAt: "desc" },
      select: { subject: true, scheduledAt: true, student: { select: PARTY } },
    }),
    prisma.conversation.findMany({
      where: { tutorId: tutorUserId },
      select: { id: true, studentId: true, permanent: true, student: { select: PARTY } },
    }),
  ]);

  const threadByStudent = new Map(threads.map((t) => [t.studentId, t.id]));
  const seen = new Map<string, { id: string; name: string; email: string; avatarUrl: string | null; subject: string | null; conversationId: string | null }>();
  // Roster first: the first source to name a student sets their subject, and
  // what they are taught now beats the subject of a trial lesson.
  // Every thread still supplies its id below; only a paid (permanent) one
  // names a student on its own — see `tutorHasStudent`.
  const paidThreads = threads.filter((t) => t.permanent).map((t) => ({ subject: null, student: t.student }));
  const rows = [...packages, ...sessions, ...bookings, ...paidThreads];
  for (const { subject, student } of rows) {
    if (!student || seen.has(student.id)) continue;
    seen.set(student.id, {
      id: student.id,
      // The tutor's own contact list: names only (`partyFor`).
      ...partyFor("tutor", student),
      avatarUrl: student.avatarUrl,
      subject,
      conversationId: threadByStudent.get(student.id) ?? null,
    });
  }
  return [...seen.values()];
}

/** One answer for every "not this student", so the form cannot test which emails are students, or learn of a block. */
const NO_CHAT =
  "We could not start a chat with that student. You can message students who have booked you — check the email, or message the IBGram team." as const;

/**
 * Tutor starts a thread with a student, by user id or by the email they signed
 * up with. Only works against a real student account this tutor already has a
 * relationship with (`tutorHasStudent`): a confirmed demo, a package, a class,
 * a booked proposal or a paid thread.
 *
 * Only for a tutor staff have approved. Anyone can sign up as a tutor, and a
 * chat is a line into a child's inbox, so an unvetted account cannot open one.
 * Not `status: "active"` as well: paused only hides the profile of a tutor who
 * still teaches.
 */
export async function startConversationAsTutor(tutorUserId: string, input: { studentId?: string; email?: string }) {
  const tutor = await prisma.tutor.findFirst({
    where: { userId: tutorUserId, deletedAt: null, approved: true },
    select: { id: true },
  });
  if (!tutor) return { error: "You can start a chat once your tutor profile is approved." as const };

  const email = input.email?.trim().toLowerCase();
  const student = input.studentId
    ? await prisma.user.findFirst({ where: { id: input.studentId, deletedAt: null }, select: { id: true, accountType: true } })
    : email
      ? await prisma.user.findFirst({ where: { email, deletedAt: null }, select: { id: true, accountType: true } })
      : null;

  if (!student || student.accountType !== "student" || student.id === tutorUserId) return { error: NO_CHAT };
  // Only a student this tutor already has (Decision 6). The same sentence as
  // every other refusal, so the email box cannot be used to test addresses.
  if (!(await tutorHasStudent({ id: tutor.id, userId: tutorUserId }, student.id))) return { error: NO_CHAT };
  // Sending already honours a block; reopening the thread must not get round it.
  if (await blockRefusal(tutorUserId, { studentId: student.id, tutorId: tutorUserId })) return { error: NO_CHAT };

  const convo = await openConversation(student.id, tutorUserId);
  // A tutor reopening a thread they closed should find it open again.
  if (convo.status !== "active") {
    const mirror = await threadsTableReady();
    await prisma.$transaction(async (tx) => {
      await tx.conversation.update({ where: { id: convo.id }, data: { status: "active" } });
      if (mirror) await mirrorStatus(tx, convo.id, "active");
    });
  }
  return { conversationId: convo.id };
}

/**
 * The other person's details for the chat's contact panel: who they are, what
 * they study or teach, and the classes the two have shared.
 */
export async function getConversationProfile(userId: string, conversationId: string) {
  const convo = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: { student: { select: PARTY }, tutor: { select: PARTY } },
  });
  if (!convo || (convo.studentId !== userId && convo.tutorId !== userId)) return null;

  const viewerRole = convo.tutorId === userId ? "tutor" : "student";
  const other = viewerRole === "tutor" ? convo.student : convo.tutor;

  const [bookings, loaded] = await Promise.all([
    prisma.demoBooking.findMany({
      where: { studentId: convo.studentId, tutorId: convo.tutorId },
      orderBy: { scheduledAt: "desc" },
      select: { id: true, subject: true, scheduledAt: true, status: true, meetLink: true },
    }),
    viewerRole === "tutor"
      ? prisma.studentProfile.findUnique({ where: { userId: other.id } })
      : prisma.tutor.findFirst({
          where: { userId: other.id, deletedAt: null },
          select: {
            slug: true, headline: true, bio: true, experienceYears: true, rating: true, reviewCount: true,
            hourlyRate: true, currency: true, approved: true, status: true, phone: true, avatarUrl: true,
            subjects: { select: { subjectName: true, curriculum: true }, orderBy: { priority: "asc" }, take: 12 },
            profile: { select: { languages: true, tags: true, responseTime: true, availabilityText: true } },
          },
        }),
  ]);

  /**
   * A student's private profile (phone, school, city, parent's name, goals) is
   * for a tutor the family has booked or paid: the rule `myProposals` keeps
   * for contact details. A thread alone is not that, since an approved tutor
   * can open one with any student's email. Until then the panel has the name
   * and email the tutor already holds.
   */
  const extra = viewerRole === "tutor" && !convo.permanent && bookings.length === 0 ? null : loaded;

  const now = Date.now();
  const upcoming = bookings
    .filter((b) => +b.scheduledAt > now && (b.status === "confirmed" || b.status === "requested"))
    .sort((a, b) => +a.scheduledAt - +b.scheduledAt)[0] ?? null;

  const facts: Array<{ label: string; value: string }> = [];
  let subjects: string[] = [];
  let publicUrl: string | null = null;
  let phone: string | null = null;

  if (viewerRole === "tutor" && extra && "curriculum" in extra) {
    phone = extra.phone;
    subjects = extra.subjects;
    if (extra.curriculum) facts.push({ label: "Curriculum", value: extra.curriculum });
    if (extra.grade) facts.push({ label: "Grade", value: extra.grade });
    if (extra.school) facts.push({ label: "School", value: extra.school });
    if (extra.city) facts.push({ label: "City", value: extra.city });
    if (extra.parentName) facts.push({ label: "Parent", value: extra.parentName });
    if (extra.learningModes.length) facts.push({ label: "Learns", value: extra.learningModes.join(", ") });
  } else if (extra && "slug" in extra) {
    phone = extra.phone;
    subjects = extra.subjects.map((s) => s.subjectName);
    if (extra.approved && extra.status === "active") publicUrl = `/tutor-profile/${extra.slug}/`;
    if (extra.experienceYears != null) facts.push({ label: "Experience", value: `${extra.experienceYears} years` });
    if (extra.rating != null) facts.push({ label: "Rating", value: `${extra.rating.toFixed(1)} (${extra.reviewCount} reviews)` });
    if (extra.hourlyRate != null) facts.push({ label: "Rate", value: `${extra.currency === "USD" ? "$" : "₹"}${Number(extra.hourlyRate)}/hr` });
    if (extra.profile?.responseTime) facts.push({ label: "Replies", value: extra.profile.responseTime });
    if (extra.profile?.availabilityText) facts.push({ label: "Available", value: extra.profile.availabilityText });
    if (extra.profile?.languages.length) facts.push({ label: "Languages", value: extra.profile.languages.join(", ") });
  }

  return {
    role: viewerRole === "tutor" ? ("student" as const) : ("tutor" as const),
    id: other.id,
    name: partyFor(viewerRole, other).name,
    // Never the student's email to a tutor: the chat is the channel, and an
    // address is a way round the platform and its safeguards (Decision 6).
    email: viewerRole === "tutor" ? null : other.email,
    // A tutor's profile photo wins over the Google picture on their login.
    avatarUrl: (extra && "avatarUrl" in extra ? normaliseImageUrl(extra.avatarUrl) : "") || other.avatarUrl,
    headline: extra && "headline" in extra ? extra.headline : null,
    bio: extra && "bio" in extra ? extra.bio : null,
    goals: extra && "goals" in extra ? extra.goals : null,
    phone,
    subjects,
    facts,
    publicUrl,
    permanent: convo.permanent,
    classes: { total: bookings.length, completed: bookings.filter((b) => b.status === "completed").length },
    upcoming,
  };
}
