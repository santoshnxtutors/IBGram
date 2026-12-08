"use server";

import { z } from "zod";

import { prisma } from "@/lib/db";
import { markTyping } from "@/lib/chat/presence";
import { SEND_REFUSAL_MESSAGES, sendRefusal } from "@/lib/threads/types";

import { AccessDeniedError, isMissingTableError, requireCapability } from "../_lib/access";
import { AuditRequiredError, mutateAs } from "../_lib/audit";
import { isPlaceholderUserId } from "../_lib/threads";
import { toTeamMessage, type TeamMessage } from "./team-thread";

/**
 * What team chat writes: a line, a read mark, a typing ping.
 *
 * Every one is scoped to the caller's own seat. A `convos.send` holder may
 * post into any customer thread through the inbox (that is how operations
 * joins one, visibly), but a team thread is a private conversation between
 * colleagues, so here the seat is required, not just the capability.
 *
 * "use server": async functions only. The schemas are module locals for that
 * reason; `page-exports.test.ts` enforces it.
 */

export type TeamPostResult = { ok: true; message: TeamMessage } | { ok: false; error: string };

const threadIdSchema = z
  .string({ message: "Which thread?" })
  .trim()
  .min(1, "Which thread?")
  .max(64, "That is not a thread id.");

/** Capped like `MESSAGE_MAX` in the chat service and the inbox reply. */
const bodySchema = z
  .string({ message: "Write a message before sending." })
  .trim()
  .min(1, "Write a message before sending.")
  .max(4000, "Keep a message under 4,000 characters.");

function describe(caught: unknown): string {
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) return "You do not have access to do that.";
  if (isMissingTableError(caught)) {
    return "Team chat is not available on this environment yet — the Phase 7 thread migration has not been run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/** Post one line into a team thread the caller is in. */
export async function postTeamMessageAction(input: { threadId: string; body: string }): Promise<TeamPostResult> {
  const ctx = await requireCapability("convos.send");
  try {
    const id = threadIdSchema.safeParse(input?.threadId);
    if (!id.success) return { ok: false, error: id.error.issues[0]?.message ?? "Which thread?" };
    const body = bodySchema.safeParse(input?.body);
    if (!body.success) return { ok: false, error: body.error.issues[0]?.message ?? "Write a message before sending." };

    if (isPlaceholderUserId(ctx.userId)) {
      return { ok: false, error: "That sign-in has no user record yet, so it cannot post in team chat." };
    }

    const thread = await prisma.thread.findFirst({
      where: { id: id.data, kind: "team" },
      select: {
        id: true,
        kind: true,
        status: true,
        participants: { select: { userId: true, role: true, invisible: true, leftAt: true } },
      },
    });
    // Not a team thread, not yours, or gone: one answer, so nobody learns which.
    if (!thread || !thread.participants.some((p) => p.userId === ctx.userId && !p.leftAt)) {
      return { ok: false, error: "That thread is not one of yours." };
    }
    // The shared contract still decides the rest: a closed thread, an observer seat.
    const refusal = sendRefusal(thread, thread.participants, {
      kind: "staff",
      userId: ctx.userId,
      staffId: ctx.staffId,
      capabilities: new Set(["convos.view", "convos.send"]),
    });
    if (refusal) return { ok: false, error: SEND_REFUSAL_MESSAGES[refusal] };

    const created = await mutateAs(ctx, {
      action: "thread.team.message",
      entityType: "Thread",
      entityId: thread.id,
      // The length, not the words: the audit trail is not a second copy of the chat.
      after: { characters: body.data.length },
      run: async (tx) => {
        const message = await tx.message.create({
          data: { threadId: thread.id, senderId: ctx.userId, kind: "text", body: body.data },
          select: { id: true, senderId: true, body: true, kind: true, createdAt: true, deletedAt: true },
        });
        // In the message's own transaction: the stream's poll watches this clock.
        await tx.thread.update({ where: { id: thread.id }, data: { lastMessageAt: message.createdAt } });
        // Your own line is not unread to you.
        await tx.threadParticipant.updateMany({
          where: { threadId: thread.id, userId: ctx.userId },
          data: { lastReadAt: message.createdAt },
        });
        return message;
      },
    });

    return { ok: true, message: toTeamMessage(created) };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * The caller has seen this thread up to now.
 *
 * Their own seat only, so it cannot mark anybody else's. Not audited: a read
 * mark changes nothing anybody could be accountable for.
 */
export async function markTeamThreadReadAction(threadId: string): Promise<{ ok: boolean }> {
  const ctx = await requireCapability("convos.send");
  const id = threadIdSchema.safeParse(threadId);
  if (!id.success || isPlaceholderUserId(ctx.userId)) return { ok: false };
  try {
    const { count } = await prisma.threadParticipant.updateMany({
      where: { threadId: id.data, userId: ctx.userId, leftAt: null, thread: { kind: "team" } },
      data: { lastReadAt: new Date() },
    });
    return { ok: count > 0 };
  } catch (caught) {
    if (isMissingTableError(caught)) return { ok: false };
    throw caught;
  }
}

/**
 * "Typing…" for the colleague in a direct thread, held in memory for a few
 * seconds (`@/lib/chat/presence`).
 *
 * No seat lookup, deliberately: the mark is keyed by the caller AND the thread,
 * and is only ever shown to somebody whose own direct thread names the caller,
 * so a mark on a thread the caller is not in is shown to nobody. A query per
 * keystroke burst would buy nothing.
 */
export async function teamTypingAction(threadId: string): Promise<void> {
  const ctx = await requireCapability("convos.send");
  const id = threadIdSchema.safeParse(threadId);
  if (!id.success) return;
  markTyping(ctx.userId, id.data);
}
