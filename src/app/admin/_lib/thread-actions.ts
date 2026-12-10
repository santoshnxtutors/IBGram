"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { tableReady } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";
import { PARENT_ROLES, normaliseRole } from "@/lib/student/family";
import {
  DISPATCH_RECIPIENT_CAP,
  dispatchEvent,
  type DispatchResult,
} from "@/lib/notifications/event";

import { isSeated, staffReplyRefusal } from "../conversations/staff-reply";
import { AccessDeniedError, isMissingTableError, requireCapability, requireConfirmed } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import { scopeWhere, withScope } from "./scope";
import {
  BROADCAST_STAFF,
  BROADCAST_USERS,
  TEAM_DIRECT,
  audienceWhere,
  directPairKey,
  isAudienceType,
  isPlaceholderUserId,
  parentRoleSpellings,
  type AudienceFilter,
} from "./threads";

/**
 * Everything the three Phase 7 surfaces write.
 *
 * Shape copied from `_lib/lead-actions.ts`: every action returns `{ ok }` or
 * `{ error }` and nothing throws. A thrown server action reaches the browser
 * as an opaque digest, so the operator who just clicked "Join" would not know
 * whether it ran — and in this file that matters more than most, because
 * joining a thread is visible to a customer.
 *
 * Every mutation goes through `mutateAs`, which writes the audit row inside the
 * same transaction as the change. An unlogged join is therefore impossible
 * rather than merely discouraged.
 *
 * "use server" means this file may export async functions and nothing else —
 * no schema, no constant, no type-as-value. The zod schemas below are module
 * locals for exactly that reason; `page-exports.test.ts` enforces it.
 */

export type ThreadActionResult = { ok: true; message: string } | { ok: false; error: string };

function describe(caught: unknown): string {
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to do that.";
  }
  if (isMissingTableError(caught)) {
    return "The conversation tables are not available on this environment yet — the Phase 7 migration has not been run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

const CONVERSATIONS = "/admin/conversations";
const BROADCASTS = "/admin/broadcasts";
const TEAM_CHAT = "/admin/team-chat";

/**
 * Zod with a message on every rule.
 *
 * The bundled zod reports "Invalid input" for any rule that does not carry
 * one, which tells the person typing a broadcast nothing about which field is
 * wrong — and a broadcast is the one form here you cannot resend to unsay.
 */
const idSchema = z.string({ message: "Which record?" }).trim().min(1, "Which record?");

/**
 * A staff reply.
 *
 * Capped at 4,000 to match `MESSAGE_MAX` in `src/lib/chat/service.ts`, so a
 * message an operator can send from the console is one a tutor could have sent
 * from the dashboard. Every rule carries its own message: this project's
 * bundled zod reports "Invalid input" for any rule that does not, which tells
 * the person typing nothing at all about what to change.
 */
const replyBodySchema = z
  .string({ message: "Write a message before sending." })
  .trim()
  .min(1, "Write a message before sending.")
  .max(4000, "Keep a message under 4,000 characters.");

/** The canned reply the text started from, when it did. Blank means typed from scratch. */
const cannedIdSchema = z
  .string({ message: "Pick the canned reply again." })
  .trim()
  .max(64, "Pick the canned reply again.");

const broadcastSchema = z.object({
  subject: z
    .string({ message: "A broadcast needs a subject." })
    .trim()
    .min(4, "Give the subject at least 4 characters — it is the only thing most people read.")
    .max(160, "Keep the subject under 160 characters."),
  body: z
    .string({ message: "A broadcast needs a message." })
    .trim()
    .min(20, "Write at least 20 characters. A one-word announcement generates replies you cannot receive.")
    .max(5000, "Keep the message under 5,000 characters."),
  reason: z
    .string({ message: "A reason is required." })
    .trim()
    .min(8, "Write a reason of at least 8 characters — it goes on the audit row."),
});

const audienceSchema = z.object({
  type: z
    .string({ message: "Pick an audience." })
    .refine(isAudienceType, "Pick students, tutors, parents, or all three."),
  city: z.string({ message: "City must be text." }).trim().max(80, "That city name is too long."),
  status: z
    .enum(["active", "invited", "suspended"], { message: "Pick active, invited or suspended." }),
});

const groupSchema = z.object({
  name: z
    .string({ message: "Name the group." })
    .trim()
    .min(3, "Give the group a name of at least 3 characters.")
    .max(80, "Keep the group name under 80 characters."),
  userIds: z
    .array(z.string().trim().min(1, "Empty participant id."), { message: "Pick the participants." })
    .min(1, "Pick at least one other person."),
});

function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the form and try again.";
}

/* -------------------------------------------------------------------------- */
/* The inbox's three operator actions                                         */
/* -------------------------------------------------------------------------- */

/**
 * Join a tutoring thread, visibly.
 *
 * The system line is not decoration and is not optional: §5.4's rule is that
 * operations may join a conversation and the people in it are told. Posting it
 * in the same transaction as the participant row is what makes "joined
 * silently" unreachable — if the message insert fails, the join rolls back.
 *
 * Idempotent through the database, not through a surrounding `if`:
 *
 *   - `updateMany` matches only a row that is invisible or has left, so an
 *     observer stepping into the open is promoted and anybody already joined
 *     matches nothing;
 *   - `createMany ... skipDuplicates` leans on the unique index on
 *     `[threadId, userId]`, so two clicks racing each other insert one row.
 *
 * The system line is posted only when one of those two actually changed
 * something, which is a read of the write's own result rather than a check
 * before it.
 */
export async function joinThreadAction(form: FormData): Promise<ThreadActionResult> {
  try {
    const ctx = await requireCapability("convos.send");
    const parsed = idSchema.safeParse(form.get("threadId"));
    if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
    const threadId = parsed.data;

    if (isPlaceholderUserId(ctx.userId)) {
      return {
        ok: false,
        error: "That sign-in has no user record yet, so it cannot be named as a participant.",
      };
    }

    const thread = await prisma.thread.findUnique({
      where: { id: threadId },
      select: { id: true, kind: true, status: true, conversationId: true },
    });
    if (!thread) return { ok: false, error: "That conversation no longer exists." };
    if (thread.kind !== "tutoring") {
      return { ok: false, error: "Only a tutoring conversation is joined this way." };
    }
    if (thread.status !== "active") {
      return { ok: false, error: "That conversation is closed. Reopen it before joining." };
    }

    const outcome = await mutateAs(ctx, {
      action: "thread.join",
      entityType: "Thread",
      entityId: threadId,
      metadata: { threadKind: thread.kind, visible: true },
      run: async (tx) => {
        const now = new Date();
        const promoted = await tx.threadParticipant.updateMany({
          where: { threadId, userId: ctx.userId, OR: [{ invisible: true }, { leftAt: { not: null } }] },
          data: { invisible: false, role: "staff", leftAt: null, joinedAt: now },
        });
        const created =
          promoted.count === 0
            ? await tx.threadParticipant.createMany({
                data: [{ threadId, userId: ctx.userId, role: "staff", invisible: false }],
                skipDuplicates: true,
              })
            : { count: 0 };

        const changed = promoted.count + created.count;
        if (changed === 0) return { joined: false };

        await tx.message.create({
          data: {
            threadId,
            // Null for a thread with no `Conversation`; a tutoring thread has
            // one, so the system line reaches the dashboards still reading the
            // old model during the dual-write window.
            conversationId: thread.conversationId,
            senderId: ctx.userId,
            kind: "system",
            body: `${ctx.username} from IB Gram operations joined this conversation.`,
          },
        });
        await tx.thread.update({ where: { id: threadId }, data: { lastMessageAt: now } });

        // The old model's clock too: the dashboards still sort by it, so
        // without this the visible "operations joined" system line does not
        // move the conversation for either party. `updateMany` so a thread
        // with no conversation cannot roll the join back. See the longer note
        // in `replyAsStaffAction`.
        if (thread.conversationId) {
          await tx.conversation.updateMany({
            where: { id: thread.conversationId },
            data: { lastMessageAt: now },
          });
        }

        return { joined: true };
      },
    });

    revalidatePath(CONVERSATIONS);
    revalidatePath(`${CONVERSATIONS}/${threadId}`);
    return {
      ok: true,
      message: outcome.joined ? "Joined, and both parties can see you." : "You were already in it.",
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Post a staff reply into a thread, and stop the SLA clock.
 *
 * ## The clock was never stopped before this existed
 *
 * `Thread.firstStaffReplyAt` was read in six places — the SLA badge, the
 * "waiting longest first" sort, the breach filter, `unansweredMinutes()` — and
 * written in none. So every support thread reported itself unanswered for
 * ever: answer a family within two minutes and the inbox would still show the
 * thread reddening through "due" into "breached", and the queue would keep
 * sorting answered threads to the top. The headline feature of the inbox was
 * wrong in the one direction nobody questions, because a queue claiming work
 * is overdue is never suspected of lying.
 *
 * ## The write is a guarded updateMany, not a read-then-write
 *
 * `firstStaffReplyAt` means FIRST, so it must be set once and never moved. The
 * obvious shape — read it, and set it if null — is a race: two staff replying
 * at the same moment both read null and the later write silently redefines
 * when the thread was first answered. `updateMany` with
 * `firstStaffReplyAt: null` in the WHERE makes the second write match no rows,
 * which is the house rule for idempotency and the reason it is a rule.
 *
 * ## Who may reply where
 *
 * A support thread is addressed to operations, so replying seats the sender
 * (visibly, as `staff`) in the same transaction. A tutoring thread belongs to
 * a tutor and a family: operations joins it first, with the visible system
 * line `joinThreadAction` posts, and only then speaks. A team thread belongs to
 * the staff in it. A broadcast is one-way and has its own page.
 */
export async function replyAsStaffAction(form: FormData): Promise<ThreadActionResult> {
  try {
    const ctx = await requireCapability("convos.send");

    const parsed = idSchema.safeParse(form.get("threadId"));
    if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
    const threadId = parsed.data;

    const bodyParsed = replyBodySchema.safeParse(form.get("body"));
    if (!bodyParsed.success) return { ok: false, error: firstIssue(bodyParsed.error) };
    const body = bodyParsed.data;

    const cannedParsed = cannedIdSchema.safeParse(form.get("cannedReplyId") ?? "");
    if (!cannedParsed.success) return { ok: false, error: firstIssue(cannedParsed.error) };

    if (isPlaceholderUserId(ctx.userId)) {
      return {
        ok: false,
        error: "That sign-in has no user record yet, so it cannot be named as the sender.",
      };
    }

    const thread = await prisma.thread.findUnique({
      where: { id: threadId },
      select: {
        id: true,
        kind: true,
        status: true,
        conversationId: true,
        firstStaffReplyAt: true,
        participants: { select: { userId: true, role: true, invisible: true, leftAt: true } },
      },
    });
    if (!thread) return { ok: false, error: "That conversation no longer exists." };

    // The contract's `sendRefusal` underneath, plus the inbox's own rules per
    // kind — shared with the page, so the composer it shows is never refused.
    const refusal = staffReplyRefusal(thread, thread.participants, {
      kind: "staff",
      userId: ctx.userId,
      staffId: ctx.staffId,
      capabilities: new Set(["convos.view", "convos.send"]),
    });
    if (refusal) return { ok: false, error: refusal };

    const support = thread.kind === "support";
    const seated = isSeated(thread.participants, ctx.userId);

    // Counted only where the table exists: an increment against a missing
    // table would abort the transaction and lose the reply with it.
    const cannedReplyId =
      cannedParsed.data && (await tableReady("CannedReply")) ? cannedParsed.data : null;
    // The support follow-up `routeSupportMessage` queued is what this reply
    // answers. Left open it goes overdue on its assignee's queue, and the next
    // message from the family finds it open and queues nothing new.
    const closeFollowUp = support && (await tableReady("WorkItem"));

    const outcome = await mutateAs(ctx, {
      action: "thread.reply",
      entityType: "Thread",
      entityId: threadId,
      metadata: { threadKind: thread.kind, characters: body.length, cannedReplyId },
      run: async (tx) => {
        const now = new Date();

        if (support && !seated) {
          // The same two idempotent writes as `joinThreadAction`: promote an
          // observer or a leaver, otherwise add the seat once.
          const promoted = await tx.threadParticipant.updateMany({
            where: { threadId, userId: ctx.userId, OR: [{ invisible: true }, { leftAt: { not: null } }] },
            data: { invisible: false, role: "staff", leftAt: null, joinedAt: now },
          });
          if (promoted.count === 0) {
            await tx.threadParticipant.createMany({
              data: [{ threadId, userId: ctx.userId, role: "staff", invisible: false }],
              skipDuplicates: true,
            });
          }
        }

        await tx.message.create({
          data: {
            threadId,
            // Null for a thread with no `Conversation` — support, team and
            // broadcast. A tutoring thread has one, so the reply reaches the
            // dashboards still reading the old model during dual-write.
            conversationId: thread.conversationId,
            senderId: ctx.userId,
            kind: "text",
            body,
          },
        });

        /**
         * Stop the clock, once.
         *
         * The guard is in the WHERE. A surrounding `if (!thread.firstStaffReplyAt)`
         * would read a value fetched before the transaction opened, and two
         * replies landing together would both pass it.
         */
        const stopped = await tx.thread.updateMany({
          where: { id: threadId, firstStaffReplyAt: null },
          data: { firstStaffReplyAt: now },
        });

        await tx.thread.update({ where: { id: threadId }, data: { lastMessageAt: now } });

        /**
         * Move the OLD model's clock too — dual-write in the other direction.
         *
         * Reads have not flipped yet: both dashboards still order their
         * conversation list by `Conversation.lastMessageAt`
         * (`listConversations` in src/lib/chat/service.ts). Updating only the
         * thread meant an operations reply did not move the conversation at
         * all — a family answered at 10:00 saw that thread sitting wherever it
         * already was, possibly far down the list, while the tutor's own
         * replies bumped to the top correctly. The reply was delivered and
         * looked ignored.
         *
         * `updateMany`, not `update`: a support, team or broadcast thread has
         * no conversation, and `update` on a missing row throws P2025 and
         * would roll back the reply itself.
         */
        if (thread.conversationId) {
          await tx.conversation.updateMany({
            where: { id: thread.conversationId },
            data: { lastMessageAt: now },
          });
        }

        /**
         * Tell the people in the thread that somebody answered.
         *
         * Without this a support reply was delivered silently: the message was
         * written, and the only way the user learned of it was opening the
         * thread on the off-chance. For a queue whose whole promise is "we will
         * reply here", that is the difference between a feature and a
         * disappointment.
         *
         * Only non-staff participants, and never the sender. Staff have the
         * inbox; the row exists for the person waiting.
         *
         * `createMany` in the same transaction as the message, so a reply can
         * never exist without its notification — the ordering that produced
         * the silent delivery in the first place.
         */
        const toNotify = thread.participants.filter(
          (p) => !p.leftAt && !p.invisible && p.role !== "staff" && p.role !== "observer" && p.userId !== ctx.userId,
        );

        if (toNotify.length > 0) {
          // The id each dashboard's list knows this thread by, in both read
          // modes: the mirrored conversation's, else its own (`dashboardId` in
          // src/lib/threads/reads.ts).
          const listId = thread.conversationId ?? threadId;
          await tx.notification.createMany({
            data: toNotify.map((p) => ({
              userId: p.userId,
              // Exactly one of userId/staffId is set — the database enforces
              // it with a check constraint.
              staffId: null,
              kind: "support.replied",
              title: "IB Gram operations replied",
              body: body.slice(0, 200),
              // Each person's own Messages page: a tutor sent to the student
              // dashboard lands on a page that refuses them. A parent shares
              // the student shell, whose list holds their support threads;
              // `/parent/` shows only their child's tutoring chats.
              href: p.role === "tutor" ? `/tutor/messages/?c=${listId}` : `/student/messages/?c=${listId}`,
              priority: "normal",
              subjectType: "Thread",
              subjectId: threadId,
            })),
            skipDuplicates: true,
          });
        }

        // `updateMany`, so a reply deleted from the library a moment ago counts
        // nothing rather than rolling the message back.
        if (cannedReplyId) {
          await tx.cannedReply.updateMany({
            where: { id: cannedReplyId, surface: "threads" },
            data: { usageCount: { increment: 1 }, lastUsedAt: now },
          });
        }

        // Status, outcome and `completedAt` in one statement, as the work
        // queue's own "Done" writes them. Only follow-ups inside the replier's
        // reach: one on a queue they cannot see is its holder's to close.
        if (closeFollowUp) {
          await tx.workItem.updateMany({
            where: withScope(
              { type: "followup", subjectType: "Thread", subjectId: threadId, status: "open" },
              scopeWhere(ctx, "work"),
            ),
            data: { status: "done", outcome: "done", completedAt: now },
          });
        }

        return { stoppedClock: stopped.count > 0 };
      },
    });

    revalidatePath(CONVERSATIONS);
    revalidatePath(`${CONVERSATIONS}/${threadId}`);

    return {
      ok: true,
      message: outcome.stoppedClock
        ? "Sent. This was the first reply, so the SLA clock has stopped."
        : "Sent.",
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Observe a thread without appearing in it.
 *
 * `convos.view`, not `convos.send`: this adds a reader, and the contract
 * refuses a post from an invisible participant anyway
 * (`observer-cannot-send`).
 *
 * `skipDuplicates` is the whole guard. It also means observing a thread you
 * already joined visibly does nothing, which is the right answer — it must
 * never downgrade a visible participant row into a hidden one.
 */
export async function observeThreadAction(form: FormData): Promise<ThreadActionResult> {
  try {
    const ctx = await requireCapability("convos.view");
    const parsed = idSchema.safeParse(form.get("threadId"));
    if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
    const threadId = parsed.data;

    if (isPlaceholderUserId(ctx.userId)) {
      return {
        ok: false,
        error: "That sign-in has no user record yet, so it cannot be named as an observer.",
      };
    }

    const thread = await prisma.thread.findUnique({
      where: { id: threadId },
      select: { id: true, kind: true },
    });
    if (!thread) return { ok: false, error: "That conversation no longer exists." };

    const outcome = await mutateAs(ctx, {
      action: "thread.observe",
      entityType: "Thread",
      entityId: threadId,
      metadata: { threadKind: thread.kind, invisible: true },
      run: (tx) =>
        tx.threadParticipant.createMany({
          data: [{ threadId, userId: ctx.userId, role: "observer", invisible: true }],
          skipDuplicates: true,
        }),
    });

    revalidatePath(CONVERSATIONS);
    revalidatePath(`${CONVERSATIONS}/${threadId}`);
    return {
      ok: true,
      message:
        outcome.count > 0
          ? "Observing. Every time you open it, the read is logged."
          : "You are already in that conversation.",
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Open a support thread with a student, tutor or parent.
 *
 * Reuses an active support thread with the same person rather than stacking a
 * second one, so an operator clicking twice does not split the history.
 *
 * ponytail: the reuse is a `findFirst` inside the transaction, not a unique
 * index — there is none on `(contextType, contextId)` and adding one would
 * collide with the legitimate `("Lead", id)` pairs. Two simultaneous submits
 * can still create two threads; add `@@unique([contextType, contextId])` if
 * that ever actually happens.
 */
export async function openSupportThreadAction(form: FormData): Promise<ThreadActionResult> {
  try {
    const ctx = await requireCapability("convos.send");
    const parsed = idSchema.safeParse(form.get("userId"));
    if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
    const userId = parsed.data;
    const subject = String(form.get("subject") ?? "").trim().slice(0, 160);

    if (isPlaceholderUserId(ctx.userId)) {
      return {
        ok: false,
        error: "That sign-in has no user record yet, so it cannot be a party to a support thread.",
      };
    }
    if (userId === ctx.userId) {
      return { ok: false, error: "You cannot open a support thread with yourself." };
    }

    const person = await prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: {
        id: true,
        accountType: true,
        familyMemberships: { where: { leftAt: null }, select: { role: true } },
      },
    });
    if (!person) return { ok: false, error: "That person no longer has an account." };

    const role =
      person.accountType === "tutor"
        ? "tutor"
        : person.accountType === "student"
          ? "student"
          : person.familyMemberships.some((m) => PARENT_ROLES.includes(normaliseRole(m.role)))
            ? "parent"
            : "student";

    const thread = await mutateAs(ctx, {
      action: "thread.support.open",
      entityType: "Thread",
      metadata: { withUserId: userId, role },
      run: async (tx) => {
        const existing = await tx.thread.findFirst({
          where: {
            kind: "support",
            status: "active",
            contextType: "Support",
            contextId: userId,
          },
          select: { id: true },
        });
        if (existing) {
          await tx.threadParticipant.createMany({
            data: [{ threadId: existing.id, userId: ctx.userId, role: "staff", invisible: false }],
            skipDuplicates: true,
          });
          return { id: existing.id, created: false };
        }

        const made = await tx.thread.create({
          data: {
            kind: "support",
            subject: subject || "Message from IB Gram operations",
            status: "active",
            contextType: "Support",
            contextId: userId,
            participants: {
              create: [
                { userId: ctx.userId, role: "staff", invisible: false },
                { userId, role, invisible: false },
              ],
            },
          },
          select: { id: true },
        });
        return { id: made.id, created: true };
      },
    });

    revalidatePath(CONVERSATIONS);
    return {
      ok: true,
      message: thread.created
        ? "Support thread opened."
        : "They already have an open support thread — you have been added to it.",
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Broadcasts                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * One `Thread`, one `ThreadParticipant` per recipient, one `Message`.
 *
 * Shared by the customer broadcast and the staff announcement, because they
 * are the same write with a different audience and a different blast radius.
 */
async function createBroadcast(input: {
  ctx: Awaited<ReturnType<typeof requireConfirmed>>;
  contextType: string;
  subject: string;
  body: string;
  reason: string;
  recipients: Array<{ id: string; email: string; role: string }>;
  previewedCount: number;
  metadata: Record<string, unknown>;
}): Promise<{ id: string; sent: number; note: string }> {
  const { ctx, recipients } = input;

  const thread = await mutateAs(ctx, {
    action: "broadcast.send",
    entityType: "Thread",
    reason: input.reason,
    metadata: {
      ...input.metadata,
      contextType: input.contextType,
      subject: input.subject,
      // Both counts, deliberately. The audience can legitimately grow between
      // the preview and the send, and the row should say what the sender was
      // shown as well as what actually went out.
      previewedRecipients: input.previewedCount,
      sentRecipients: recipients.length,
    },
    // One insert per recipient; the 5s default is not enough for a few
    // thousand of them.
    transaction: { timeout: 30_000, maxWait: 30_000 },
    run: async (tx) => {
      const now = new Date();
      const made = await tx.thread.create({
        data: {
          kind: "broadcast",
          subject: input.subject,
          status: "active",
          contextType: input.contextType,
          lastMessageAt: now,
        },
        select: { id: true },
      });

      await tx.threadParticipant.createMany({
        // Recipients only. The sender is identified by `Message.senderId`, so
        // "who was sent it" is exactly this set and the acknowledgement list
        // cannot be padded by the person who wrote the announcement.
        data: recipients.map((recipient) => ({
          threadId: made.id,
          userId: recipient.id,
          role: recipient.role,
          invisible: false,
        })),
        skipDuplicates: true,
      });

      await tx.message.create({
        data: { threadId: made.id, senderId: ctx.userId, kind: "text", body: input.body },
      });

      return made;
    },
  });

  /**
   * The email leg, through the volume guard — never `sendMail`.
   *
   * One `dispatchEvent` rather than a `sendGuardedEmail` per recipient, and
   * the difference matters:
   *
   *   - `dispatchEvent` reads the §5.3 notification matrix, so each recipient
   *     gets the channels their own `NotificationPreference` asks for and
   *     somebody who switched email off stays off. A direct send loop would
   *     honour the ceilings and ignore the opt-outs, which is the half of the
   *     guard that generates complaints.
   *   - `userIds` in the payload is load-bearing. Without it `namedUserIds`
   *     finds nobody, a rule for audience "student" resolves to EVERY student,
   *     and one broadcast to a city emails the whole user base.
   *
   * It never throws and it caps its own fan-out at
   * `DISPATCH_RECIPIENT_CAP`, reporting the overflow rather than truncating
   * silently. `recordEvent` is deliberately NOT called first: it throws, and
   * `EventLog` does not exist until the Phase 7 migration runs, so a missing
   * table would take the whole send down after the thread was already written.
   */
  const dispatch = await dispatchEvent({
    type: "broadcast.sent",
    subjectType: "Thread",
    subjectId: thread.id,
    payload: {
      userIds: recipients.map((recipient) => recipient.id),
      broadcastId: thread.id,
      subject: input.subject,
      body: input.body,
    },
  });

  return { id: thread.id, sent: recipients.length, note: describeDispatch(dispatch) };
}

/**
 * What the dispatch actually did, in a sentence the operator can act on.
 *
 * Each branch is a different thing to do about it: no rule means somebody has
 * to enable one, a cap hit means the rest need a second send, and an error
 * means the in-app message landed and the email did not.
 */
function describeDispatch(dispatch: DispatchResult): string {
  if (dispatch.error) {
    return `In-app delivery is done. The email leg reported: ${dispatch.error}`;
  }
  if (dispatch.rules === 0) {
    return "Posted to each recipient's messages. No enabled notification rule matches broadcast.sent, so nobody was notified or emailed — add one on /admin/system/notifications.";
  }
  const parts = [`${dispatch.emails} emailed`, `${dispatch.inapp} notified in-app`];
  // "Waiting for the digest" would be false: the weekly digest summarises a
  // person's week and does not carry broadcasts, so a digest-only recipient is
  // counted and then skipped — nothing is queued and they are never told.
  // Reading "waiting" is how an operator concludes a broadcast reached people
  // it did not.
  if (dispatch.digest > 0) {
    parts.push(`${dispatch.digest} NOT notified (digest-only: the weekly digest does not carry broadcasts)`);
  }
  if (dispatch.dryRun > 0) parts.push(`${dispatch.dryRun} on a dry-run rule`);
  if (dispatch.capped > 0) {
    parts.push(
      `${dispatch.capped} over the ${DISPATCH_RECIPIENT_CAP}-recipient cap and NOT emailed`,
    );
  }
  // WHICH 200 were emailed, not just how many were not. The cap used to take
  // the oldest accounts by signup date every time, so "200 emailed" twice over
  // meant the same 200 people twice and the rest never — a sentence saying
  // only the count let that run indefinitely without looking wrong.
  return `${parts.join(", ")}.${dispatch.cohort ? ` ${dispatch.cohort}` : ""}`;
}

/**
 * Send a broadcast to a filtered audience of customers.
 *
 * `requireConfirmed` with an eight-character reason, exactly as Phase 5's money
 * actions do, because the failure mode is the same shape: a broadcast to the
 * wrong audience cannot be recalled and there is no undo to offer afterwards.
 *
 * The audience is re-resolved here from the filter, never taken from the
 * client. The count shown on the page is passed in only so the audit row can
 * record what the sender believed they were sending to.
 */
export async function sendBroadcastAction(input: {
  subject: string;
  body: string;
  reason: string;
  audience: { type: string; city: string; status: string };
  previewedCount: number;
}): Promise<ThreadActionResult> {
  try {
    const fields = broadcastSchema.safeParse(input);
    if (!fields.success) return { ok: false, error: firstIssue(fields.error) };

    const audience = audienceSchema.safeParse(input.audience);
    if (!audience.success) return { ok: false, error: firstIssue(audience.error) };

    const ctx = await requireConfirmed("broadcast.send", fields.data.reason);
    if (isPlaceholderUserId(ctx.userId)) {
      return { ok: false, error: "That sign-in has no user record yet, so it cannot send a broadcast." };
    }

    const filter = audience.data as AudienceFilter;
    const people = await prisma.user.findMany({
      where: audienceWhere(filter, await parentRoleSpellings()),
      select: {
        id: true,
        email: true,
        accountType: true,
        familyMemberships: { where: { leftAt: null }, select: { role: true } },
      },
    });

    if (people.length === 0) {
      return { ok: false, error: "Nobody matches that audience, so there is nothing to send." };
    }

    const outcome = await createBroadcast({
      ctx,
      contextType: BROADCAST_USERS,
      subject: fields.data.subject,
      body: fields.data.body,
      reason: fields.data.reason,
      previewedCount: input.previewedCount,
      metadata: { audience: filter },
      recipients: people.map((person) => ({
        id: person.id,
        email: person.email,
        role:
          person.accountType === "tutor"
            ? "tutor"
            : person.accountType === "student"
              ? "student"
              : person.familyMemberships.length > 0
                ? "parent"
                : "student",
      })),
    });

    revalidatePath(BROADCASTS);
    return { ok: true, message: `Sent to ${outcome.sent}. ${outcome.note}` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * The staff announcement: the same write, aimed at active staff, with a "Got
 * it" each of them has to press.
 *
 * Gated on `broadcast.send` like its customer-facing sibling — the page is
 * reachable with `convos.send`, so a manager can use team chat and cannot
 * announce to the whole company, which is the intended split.
 */
export async function sendStaffBroadcastAction(input: {
  subject: string;
  body: string;
  reason: string;
}): Promise<ThreadActionResult> {
  try {
    const fields = broadcastSchema.safeParse(input);
    if (!fields.success) return { ok: false, error: firstIssue(fields.error) };

    const ctx = await requireConfirmed("broadcast.send", fields.data.reason);
    if (isPlaceholderUserId(ctx.userId)) {
      return { ok: false, error: "That sign-in has no user record yet, so it cannot send an announcement." };
    }

    const staff = await prisma.staffMember.findMany({
      where: { status: "active", userId: { not: ctx.userId } },
      select: { user: { select: { id: true, email: true } } },
    });
    if (staff.length === 0) {
      return { ok: false, error: "There is nobody else on the active staff list to announce to." };
    }

    const outcome = await createBroadcast({
      ctx,
      contextType: BROADCAST_STAFF,
      subject: fields.data.subject,
      body: fields.data.body,
      reason: fields.data.reason,
      previewedCount: staff.length,
      metadata: { audience: { type: "staff" } },
      recipients: staff.map((row) => ({ id: row.user.id, email: row.user.email, role: "staff" })),
    });

    revalidatePath(TEAM_CHAT);
    return { ok: true, message: `Announced to ${outcome.sent} colleagues. ${outcome.note}` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * "Got it".
 *
 * The guard is the `where` clause: `acknowledgedAt: null` means a second press
 * matches no row and the first timestamp stands, so the acknowledgement list
 * records when somebody actually read it rather than when they last clicked.
 * It is also scoped to the caller's own participant row, so this cannot
 * acknowledge on anybody else's behalf.
 */
export async function acknowledgeBroadcastAction(form: FormData): Promise<ThreadActionResult> {
  try {
    const ctx = await requireCapability("convos.view");
    const parsed = idSchema.safeParse(form.get("threadId"));
    if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
    const threadId = parsed.data;

    if (isPlaceholderUserId(ctx.userId)) {
      return { ok: false, error: "That sign-in has no user record yet, so it cannot acknowledge." };
    }

    const outcome = await mutateAs(ctx, {
      action: "broadcast.acknowledge",
      entityType: "Thread",
      entityId: threadId,
      run: (tx) => {
        const now = new Date();
        return tx.threadParticipant.updateMany({
          where: { threadId, userId: ctx.userId, acknowledgedAt: null },
          data: { acknowledgedAt: now, lastReadAt: now },
        });
      },
    });

    revalidatePath(TEAM_CHAT);
    return {
      ok: true,
      message: outcome.count > 0 ? "Noted." : "Already acknowledged.",
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Team chat                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Open or reuse a direct thread with one colleague.
 *
 * The pair is keyed deterministically — `contextId` is the two user ids sorted
 * and joined — so "open or reuse" is a lookup on an indexed column rather than
 * a scan for a thread whose participant set happens to match.
 *
 * ponytail: `(contextType, contextId)` is indexed but not unique, so two
 * simultaneous clicks can still make two threads. Same upgrade path as the
 * support thread: a unique index, once nothing else shares that pair.
 */
export async function openDirectTeamThreadAction(form: FormData): Promise<ThreadActionResult> {
  try {
    const ctx = await requireCapability("convos.send");
    const parsed = idSchema.safeParse(form.get("userId"));
    if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
    const other = parsed.data;

    if (isPlaceholderUserId(ctx.userId)) {
      return { ok: false, error: "That sign-in has no user record yet, so it cannot open a thread." };
    }
    if (other === ctx.userId) return { ok: false, error: "Pick somebody other than yourself." };

    const colleague = await prisma.staffMember.findFirst({
      where: { userId: other, status: "active" },
      select: { id: true },
    });
    if (!colleague) return { ok: false, error: "That person is not on the active staff list." };

    const key = directPairKey(ctx.userId, other);

    const outcome = await mutateAs(ctx, {
      action: "thread.team.direct",
      entityType: "Thread",
      metadata: { withUserId: other, pairKey: key },
      run: async (tx) => {
        const existing = await tx.thread.findFirst({
          where: { kind: "team", contextType: TEAM_DIRECT, contextId: key },
          select: { id: true },
        });
        if (existing) {
          // Rejoin, in case either of them had left it.
          await tx.threadParticipant.updateMany({
            where: { threadId: existing.id, userId: { in: [ctx.userId, other] } },
            data: { leftAt: null },
          });
          return { id: existing.id, created: false };
        }

        const made = await tx.thread.create({
          data: {
            kind: "team",
            status: "active",
            contextType: TEAM_DIRECT,
            contextId: key,
            participants: {
              create: [
                { userId: ctx.userId, role: "staff", invisible: false },
                { userId: other, role: "staff", invisible: false },
              ],
            },
          },
          select: { id: true },
        });
        return { id: made.id, created: true };
      },
    });

    revalidatePath(TEAM_CHAT);
    return {
      ok: true,
      message: outcome.created ? "Thread opened." : "You already had a thread with them.",
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/** A named group thread with the people you picked, plus you. */
export async function createTeamGroupAction(input: {
  name: string;
  userIds: string[];
}): Promise<ThreadActionResult> {
  try {
    const ctx = await requireCapability("convos.send");
    const parsed = groupSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };

    if (isPlaceholderUserId(ctx.userId)) {
      return { ok: false, error: "That sign-in has no user record yet, so it cannot open a group." };
    }

    const wanted = [...new Set(parsed.data.userIds)].filter((id) => id !== ctx.userId);
    if (wanted.length === 0) return { ok: false, error: "Pick at least one other person." };

    const staff = await prisma.staffMember.findMany({
      where: { userId: { in: wanted }, status: "active" },
      select: { userId: true },
    });
    if (staff.length !== wanted.length) {
      return { ok: false, error: "One of those people is not on the active staff list." };
    }

    await mutateAs(ctx, {
      action: "thread.team.group",
      entityType: "Thread",
      reason: `Group "${parsed.data.name}"`,
      metadata: { name: parsed.data.name, members: wanted.length + 1 },
      run: (tx) =>
        tx.thread.create({
          data: {
            kind: "team",
            subject: parsed.data.name,
            status: "active",
            participants: {
              create: [ctx.userId, ...wanted].map((userId) => ({
                userId,
                role: "staff",
                invisible: false,
              })),
            },
          },
          select: { id: true },
        }),
    });

    revalidatePath(TEAM_CHAT);
    return { ok: true, message: `"${parsed.data.name}" created with ${wanted.length + 1} people.` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
