import "server-only";

import { prisma } from "@/lib/db";
import { dispatchEvent } from "@/lib/notifications/event";
import { isMissingSchema } from "@/lib/student/payments";
import { REPORT_REASON_LABELS, parseReport } from "@/lib/student/support";

/**
 * Report a message, block its sender, and the check that makes a block mean
 * something — studentplan.md §S4: "report a message, block, and an escalation
 * straight to ops".
 *
 * Nothing here decides who in operations hears. A report writes an `EventLog`
 * row and hands it to `dispatchEvent`, and the `NotificationRule` rows choose
 * the audience — so this file never names a person, a level or an inbox, and
 * changing who is on the safety rota is a row in the rules grid, not a deploy.
 */

/**
 * What a blocked sender is told.
 *
 * Bland on purpose. A block is silent (see `UserBlock` in the schema): "they
 * blocked you" is how a block turns into an escalation, so the sender learns
 * only that this one message did not go — and is pointed at the people who
 * already have the report.
 */
export const BLOCKED_SEND =
  "This message could not be delivered. If it keeps happening, message the IBGram team." as const;

/**
 * The send path's question: has the other person in this conversation blocked
 * the sender?
 *
 * Returns the refusal for `participantConversation` in `service.ts` to hand
 * back, or null. That one function is the right seat because text, uploads and
 * class cards all pass through it: a block checked on text alone would still
 * let a blocked tutor post a class into the child's chat.
 *
 * One-directional, like the table. The person who blocked can still write; the
 * person blocked cannot write to them.
 *
 * A missing `UserBlock` table means nobody has blocked anybody, which is true,
 * and must not stop every message on an environment the migration has not
 * reached.
 */
export async function blockRefusal(
  senderId: string,
  convo: { studentId: string; tutorId: string },
): Promise<{ error: typeof BLOCKED_SEND } | null> {
  const recipientId = convo.studentId === senderId ? convo.tutorId : convo.studentId;
  try {
    const block = await prisma.userBlock.findUnique({
      where: { blockerId_blockedId: { blockerId: recipientId, blockedId: senderId } },
      select: { id: true },
    });
    return block ? { error: BLOCKED_SEND } : null;
  } catch (caught) {
    if (isMissingSchema(caught)) return null;
    throw caught;
  }
}

/**
 * The same question for a room with more than one reader: has ANYONE the
 * sender would be writing to blocked them?
 *
 * The live classroom's chat goes to everybody seated in the class, not to one
 * other party, so `blockRefusal`'s two-person shape does not fit it. A child
 * who blocked their tutor and then sits in that tutor's lesson must not
 * receive the tutor's chat there either — "can no longer message you" is a
 * promise about the person, not about one screen.
 *
 * Same silent refusal, same one direction, same tolerance of an unmigrated
 * table.
 */
export async function blockRefusalAmong(
  senderId: string,
  recipientIds: readonly string[],
): Promise<{ error: typeof BLOCKED_SEND } | null> {
  const others = recipientIds.filter((id) => id && id !== senderId);
  if (others.length === 0) return null;
  try {
    const block = await prisma.userBlock.findFirst({
      where: { blockedId: senderId, blockerId: { in: others } },
      select: { id: true },
    });
    return block ? { error: BLOCKED_SEND } : null;
  } catch (caught) {
    if (isMissingSchema(caught)) return null;
    throw caught;
  }
}

/**
 * WHICH of these readers blocked the sender.
 *
 * A tutor's broadcast is one copy per student, not one room, so refusing the
 * whole send the way `blockRefusalAmong` does would let one block stop every
 * other student's copy. It leaves out exactly the people who blocked the
 * sender instead. The caller must not say who was left out: a block is silent.
 *
 * Same direction, same tolerance of an unmigrated table as the two above.
 */
export async function blockersAmong(senderId: string, recipientIds: readonly string[]): Promise<Set<string>> {
  const others = recipientIds.filter((id) => id && id !== senderId);
  if (others.length === 0) return new Set();
  try {
    const rows = await prisma.userBlock.findMany({
      where: { blockedId: senderId, blockerId: { in: others } },
      select: { blockerId: true },
    });
    return new Set(rows.map((row) => row.blockerId));
  } catch (caught) {
    if (isMissingSchema(caught)) return new Set();
    throw caught;
  }
}

export type ReportResult = { ok: true; message: string } | { ok: false; error: string };

const NOT_YOURS = "That message is not in one of your conversations.";

/**
 * File a report on one message, and block its sender if asked.
 *
 * ## Who may report what
 *
 * The reporter must be the student or the tutor of the conversation the
 * message is in, and must not be its sender. A message that is not found and
 * a message in somebody else's conversation get the SAME answer, so an id
 * cannot be used to learn that a conversation exists.
 *
 * Only a tutoring conversation. A support thread is already a conversation
 * with operations; reporting into it would put a complaint about the team in
 * the queue that team works.
 *
 * ## Block always comes with a report
 *
 * There is no block without one. Blocking one's own current tutor is allowed —
 * a child who feels unsafe must not be told they can't — and it is exactly the
 * block operations most need to see the same day. Making block a box on the
 * report, rather than a button of its own, is what guarantees that.
 *
 * ## One transaction, and the event is inside it
 *
 * The report, the block and the `EventLog` row commit together. A report that
 * saved without its event would sit in a table while nobody was told, and the
 * reporter would have been thanked for an escalation that never happened. The
 * dispatch itself runs after the commit — it sends email, and email is not
 * something to do inside a transaction that can still roll back.
 *
 * ## Pressing Report twice is one report
 *
 * `createMany … skipDuplicates` against the unique keys on
 * `[messageId, reporterId]` and `[blockerId, blockedId]`. When neither write
 * changed anything there is nothing new to tell operations, so no event is
 * written — a double tap must not page the safety rota twice.
 */
export async function fileReport(
  reporterId: string,
  input: { messageId?: unknown; reason?: unknown; note?: unknown; block?: unknown },
): Promise<ReportResult> {
  const draft = parseReport(input);
  if (!draft.ok) return draft;

  const messageId = typeof input.messageId === "string" ? input.messageId.trim() : "";
  if (!reporterId || !messageId) return { ok: false, error: NOT_YOURS };
  const block = input.block === true;

  try {
    const message = await prisma.message.findUnique({
      where: { id: messageId },
      select: {
        senderId: true,
        kind: true,
        threadId: true,
        conversation: { select: { studentId: true, tutorId: true } },
      },
    });
    const convo = message?.conversation;
    if (!message || !convo || (convo.studentId !== reporterId && convo.tutorId !== reporterId)) {
      return { ok: false, error: NOT_YOURS };
    }
    if (message.senderId === reporterId) {
      return { ok: false, error: "That is your own message. Unsend it instead." };
    }
    if (message.kind === "system") {
      return { ok: false, error: "That line is the conversation's own notice, not something a person wrote." };
    }

    const role = convo.studentId === reporterId ? "student" : "tutor";
    const otherRole = role === "student" ? "tutor" : "student";
    // An operations reply inside a tutoring thread can be reported, but the
    // block is between the two people the conversation belongs to.
    if (block && message.senderId !== (role === "student" ? convo.tutorId : convo.studentId)) {
      return { ok: false, error: `Only the ${otherRole} in this conversation can be blocked. Send the report without blocking.` };
    }

    const label = REPORT_REASON_LABELS[draft.reason];
    /**
     * Where staff go to act on it — ALWAYS somewhere.
     *
     * A message from before the conversations were mirrored into threads has
     * no `threadId`, and this used to be `null` for it: the report was filed
     * and staff were notified with no link to follow. The open-reports queue
     * lists every report whatever its thread, so it is the honest fallback.
     */
    const review = message.threadId ? `/admin/conversations/${message.threadId}` : "/admin/conversations/reports";
    const site = (process.env.NEXT_PUBLIC_SITE_URL || "https://www.ibgram.com").replace(/\/$/, "");

    const outcome = await prisma.$transaction(async (tx) => {
      const filed = await tx.messageReport.createMany({
        data: [{ messageId, reporterId, reason: draft.reason, note: draft.note }],
        skipDuplicates: true,
      });
      const blocked = block
        ? await tx.userBlock.createMany({
            data: [{ blockerId: reporterId, blockedId: message.senderId, reason: draft.reason }],
            skipDuplicates: true,
          })
        : { count: 0 };
      if (filed.count === 0 && blocked.count === 0) return null;

      /**
       * What operations are told, and what they are NOT.
       *
       * The reported text stays out of the payload. Every string in it can
       * reach a staff inbox and an email body through the rule's template, and
       * a notification is no place to re-send possibly abusive content to
       * every member of staff. The reason, the roles and a link to the
       * conversation are enough to act on.
       *
       * No `userId` keys either: `dispatchEvent` reads those as "notify these
       * people", and the reporter is not the audience.
       */
      const payload = {
        messageId,
        reason: draft.reason,
        reporterRole: role,
        blocked: block,
        body:
          filed.count > 0
            ? `A ${role} reported a message for “${label}”${blocked.count > 0 ? ` and blocked the ${otherRole}` : ""}.`
            : `A ${role} blocked the ${otherRole}, from a message they had already reported.`,
        ...(review ? { href: review, ctaHref: `${site}${review}`, ctaLabel: "Review the report" } : {}),
      };

      const event = await tx.eventLog.create({
        data: {
          type: "message.reported",
          actorType: "user",
          actorId: reporterId,
          subjectType: "Message",
          subjectId: messageId,
          payload,
        },
        select: { id: true },
      });
      return { eventId: event.id, payload };
    });

    if (!outcome) {
      return { ok: true, message: "You have already reported this message. The IBGram team has it." };
    }

    await dispatchEvent({
      id: outcome.eventId,
      type: "message.reported",
      subjectType: "Message",
      subjectId: messageId,
      payload: outcome.payload,
    });

    return {
      ok: true,
      message: block
        ? `Reported and blocked. The ${otherRole} can no longer message you here, and is not told. The IBGram team will review it.`
        : "Reported. The IBGram team will review it, and the sender is not told.",
    };
  } catch (caught) {
    if (isMissingSchema(caught)) {
      return {
        ok: false,
        error: "Reporting is not switched on yet on this environment. Message the IBGram team from the support tab instead.",
      };
    }
    throw caught;
  }
}
