import type { NextRequest } from "next/server";
import { z } from "zod";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { routeSupportMessage } from "@/lib/support/routing";

export const dynamic = "force-dynamic";

/**
 * "Message operations" — the user side of §5.4's support threads.
 *
 * Makes the thread exist with `kind: "support"`, the user as a participant and
 * their words as its first message, then hands it to operations the same way
 * the student Messages page does: a WorkItem routed by the `support` rules,
 * and the `support.message` event. The SLA clock and the staff reply find the
 * thread by those facts.
 */

/**
 * Every rule carries its own message.
 *
 * Zod's bundled default is the useless "Invalid input" for anything without
 * one, and this text is shown to a person who is already having a problem.
 */
const supportSchema = z.object({
  subject: z
    .string({ message: "Tell operations what you need help with." })
    .trim()
    .min(5, "Tell operations a little more about what you need.")
    .max(300, "Please keep this to 300 characters — the rest can go in the thread."),
});

/** How many support threads one person may have open at once. */
const OPEN_THREAD_LIMIT = 3;

/** Prisma's "table does not exist", matched by code so nothing else is swallowed. */
function isMissingTable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P2021" || code === "42P01") return true;
  const cause = (error as { cause?: unknown }).cause;
  return Boolean(cause && cause !== error && isMissingTable(cause));
}

export async function POST(request: NextRequest) {
  const user = await getServerUser();
  if (!user) return Response.json({ error: "Not signed in." }, { status: 401 });

  const parsed = supportSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Tell operations what you need help with." },
      { status: 400 },
    );
  }

  // The participant role, not a permission: "parent" arrives with the parent
  // accounts in a later phase, and staff open support threads from the inbox.
  const role = user.accountType === "tutor" ? "tutor" : "student";

  try {
    const open = await prisma.thread.count({
      where: {
        kind: "support",
        status: "active",
        participants: { some: { userId: user.id, leftAt: null } },
      },
    });
    if (open >= OPEN_THREAD_LIMIT) {
      return Response.json(
        { error: "You already have a few support threads open. Operations will reply in one of those." },
        { status: 429 },
      );
    }

    /**
     * The user's words become a real first MESSAGE, not just the subject.
     *
     * They were stored only in `Thread.subject` because `Message.conversationId`
     * was `NOT NULL` and a support thread has no conversation — so the thread
     * opened with an empty transcript and what the person actually typed
     * survived only as a title. Operations saw a subject line and no problem
     * statement; the user opened the thread and saw none of what they had
     * written.
     *
     * Phase 7 relaxed that column precisely so support, team and broadcast
     * threads could hold messages. This is the first use of it.
     *
     * One transaction: a thread with a participant and no message is the state
     * that produced the empty transcript, and it must not be reachable again
     * through a partial failure.
     */
    const now = new Date();
    const thread = await prisma.$transaction(async (tx) => {
      const created = await tx.thread.create({
        data: {
          kind: "support",
          subject: parsed.data.subject,
          status: "active",
          lastMessageAt: now,
          participants: { create: { userId: user.id, role } },
        },
        select: { id: true },
      });

      await tx.message.create({
        data: {
          threadId: created.id,
          // Null, and allowed to be: there is no conversation behind a support
          // thread. See the migration note in 001-threads.sql.
          conversationId: null,
          senderId: user.id,
          kind: "text",
          body: parsed.data.subject,
          createdAt: now,
        },
      });

      return created;
    });

    // After the commit, and it never throws: the thread exists whatever the
    // queue does, and a failure there is logged rather than shown to the user.
    await routeSupportMessage({ threadId: thread.id, writer: { id: user.id, role }, body: parsed.data.subject });

    return Response.json({ threadId: thread.id });
  } catch (caught) {
    // The §5.4 migration has not been applied everywhere yet. A 503 with a
    // reason beats a 500 with an HTML body at a button a user just pressed.
    if (isMissingTable(caught)) {
      return Response.json(
        { error: "Support messaging is not switched on yet. Please email us in the meantime." },
        { status: 503 },
      );
    }
    throw caught;
  }
}
