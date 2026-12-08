"use server";

/**
 * The two things a student can CHANGE from Messages (studentplan.md §S4).
 *
 * `"use server"` means this file may export async functions and nothing else —
 * no constants and no types, which is why `S4Result` lives in
 * `@/lib/student/support-loader` beside the shapes it answers with.
 *
 * Both actions re-derive the viewer from the session cookie. Neither takes an
 * id from the client: the support thread is looked up from the signed-in
 * user's own participant rows, and the event type is checked against the
 * student audience of the one catalogue. There is no argument either of these
 * accepts that could reach another person's row.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { dispatchEvent } from "@/lib/notifications/event";
import { CHANNELS } from "@/lib/notifications/types";
import { isMissingSchema } from "@/lib/student/payments";
import {
  STUDENT_POST_REFUSAL_MESSAGES,
  SUPPORT_RESPONSE_WINDOW_HOURS,
  postRefusal,
  supportThreadDraft,
  supportThreadFor,
  type StudentViewer,
} from "@/lib/student/support";
import { STUDENT_EVENTS, type S4Result } from "@/lib/student/support-loader";

/**
 * Matches `MESSAGE_MAX` in `@/lib/chat/service`, copied rather than imported.
 *
 * That module pulls the upload store and the whole chat write path in with it,
 * and an action file is not somewhere to drag a dependency graph for one
 * integer. If the ceiling ever changes it changes in both places, and the only
 * symptom of missing one is a slightly different error message.
 */
const BODY_MAX = 4000;

/** Every rule carries its message; the bundled Zod says "Invalid input" otherwise. */
const messageSchema = z.object({
  body: z
    .string({ message: "Write your message first." })
    .trim()
    .min(5, { message: "Tell us a little more — a few words is hard to act on." })
    .max(BODY_MAX, {
      message: "That is longer than one message can be. Send the rest as a second message.",
    }),
});

const preferenceSchema = z.object({
  eventType: z
    .string({ message: "Pick which email this setting is for." })
    .trim()
    .min(1, { message: "Pick which email this setting is for." }),
  channels: z.array(
    z.enum(CHANNELS, { message: "A channel must be in-app, email or the weekly digest." }),
    { message: "Choose how you want to be told, or switch this off." },
  ),
});

function viewerFor(user: { id: string; accountType: string | null }): StudentViewer {
  return { userId: user.id, role: user.accountType === "tutor" ? "tutor" : "student" };
}

const NOT_MIGRATED =
  "Support messaging is not switched on yet on this environment, so this could not be sent. Please email us in the meantime.";

/**
 * Write to the IBGram team — appending to the one open support thread, or
 * opening it.
 *
 * ## Why this is not the existing `/api/threads/support` route
 *
 * That route creates a NEW thread per submission and allows three open at
 * once, which was right while it was only a "contact us" button. §S4 asks for
 * *the* support thread: one conversation, on the record, that operations can
 * answer in. `supportThreadFor()` and `supportThreadDraft()` hold that
 * invariant and are tested, so this calls them instead of restating it. The
 * old route stays where it is for the tutor dialog.
 *
 * ## Why the refusal is re-checked here
 *
 * The thread id comes from the database, not the request, but the thread's
 * STATE comes from whenever the page was rendered. Operations can close a
 * thread between the student loading this page and pressing send, so
 * `postRefusal` runs again on the write path and answers in the student's own
 * words rather than failing a constraint.
 */
export async function sendToSupport(input: { body: string }): Promise<S4Result> {
  const user = await getServerUser();
  if (!user) return { ok: false, error: "Sign in to send a message." };

  const parsed = messageSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Write your message first." };
  }

  const viewer = viewerFor(user);
  const body = parsed.data.body;
  const now = new Date();

  try {
    const rows = await prisma.thread.findMany({
      where: { kind: "support", participants: { some: { userId: user.id, leftAt: null } } },
      select: {
        id: true,
        kind: true,
        status: true,
        createdAt: true,
        participants: { select: { userId: true, role: true, invisible: true, leftAt: true } },
      },
    });

    const existing = supportThreadFor(user.id, rows);

    if (existing) {
      const refusal = postRefusal(existing, viewer);
      if (refusal) return { ok: false, error: STUDENT_POST_REFUSAL_MESSAGES[refusal] };

      await prisma.$transaction([
        prisma.message.create({
          data: {
            threadId: existing.id,
            // Null, and allowed to be: there is no `Conversation` behind a
            // support thread. See the note in 001-threads.sql.
            conversationId: null,
            senderId: user.id,
            kind: "text",
            body,
            createdAt: now,
          },
        }),
        prisma.thread.update({ where: { id: existing.id }, data: { lastMessageAt: now } }),
      ]);

      await routeToOps(existing.id, user.id, body);
      revalidatePath("/student/messages");
      return { ok: true, message: "Sent. It is in the conversation below, on the record." };
    }

    /**
     * One transaction, because a thread with a participant and no message is
     * exactly the state that produced an empty transcript once before: the
     * student's words survived only as a title, operations saw a subject line
     * and no problem statement, and nobody could tell it had happened.
     */
    const draft = supportThreadDraft(user.id);
    const threadId = await prisma.$transaction(async (tx) => {
      const thread = await tx.thread.create({
        data: {
          kind: draft.kind,
          subject: draft.subject,
          status: draft.status,
          lastMessageAt: now,
          // Operations are NOT seated here. A support thread with no staff
          // seat is what the inbox's "nobody has replied" query looks for.
          participants: {
            create: draft.participants.map((seat) => ({ userId: seat.userId, role: seat.role })),
          },
        },
        select: { id: true },
      });

      await tx.message.create({
        data: {
          threadId: thread.id,
          conversationId: null,
          senderId: user.id,
          kind: "text",
          body,
          createdAt: now,
        },
      });
      return thread.id;
    });

    await routeToOps(threadId, user.id, body);
    revalidatePath("/student/messages");
    return {
      ok: true,
      message: `Sent to the IBGram team. Somebody answers within ${SUPPORT_RESPONSE_WINDOW_HOURS} hours, in this conversation.`,
    };
  } catch (caught) {
    if (isMissingSchema(caught)) return { ok: false, error: NOT_MIGRATED };
    throw caught;
  }
}

/**
 * Tell operations a student wrote to support.
 *
 * One open `WorkItem` per thread, so a burst of messages is one queue row, not
 * ten; the next message after ops closes it opens a fresh one. The event fires
 * on every message — who hears it, and how often by email, is a
 * `NotificationRule` row with its own throttle. Runs after the message is
 * committed and never fails the send: `dispatchEvent` cannot throw, and a
 * WorkItem failure is logged, not raised.
 */
async function routeToOps(threadId: string, studentId: string, body: string): Promise<void> {
  try {
    const open = await prisma.workItem.count({
      where: { type: "followup", subjectType: "Thread", subjectId: threadId, status: "open" },
    });
    if (open === 0) {
      await prisma.workItem.create({
        data: {
          type: "followup",
          title: "Student wrote to IBGram support",
          notes: body.slice(0, 500),
          subjectType: "Thread",
          subjectId: threadId,
          priority: 2,
          status: "open",
        },
      });
    }
  } catch (caught) {
    // The message is already committed; throwing here would tell the student
    // it failed and invite a duplicate resend.
    if (!isMissingSchema(caught)) console.error(`[support] could not queue thread ${threadId}:`, caught);
  }

  await dispatchEvent({
    type: "support.message",
    subjectType: "Thread",
    subjectId: threadId,
    payload: { threadId, studentId, body, href: `/admin/conversations/${threadId}/` },
  });
}

/**
 * Save the channels for one event.
 *
 * An empty array is a real saved value and NOT a deletion: an absent row means
 * "follow the platform rule", a present row with no channels means a
 * deliberate opt-out. Deleting the row to mean "off" would switch email back
 * on for everybody who had turned it off.
 */
export async function saveEmailPreference(input: {
  eventType: string;
  channels: string[];
}): Promise<S4Result> {
  const user = await getServerUser();
  if (!user) return { ok: false, error: "Sign in to change this." };

  const parsed = preferenceSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Please try that again." };
  }

  // Checked against the catalogue's student audience, so a stale or edited
  // value cannot write a preference row for an email students never receive.
  const known = STUDENT_EVENTS.find((event) => event.type === parsed.data.eventType);
  if (!known) return { ok: false, error: "That is not an email students are sent." };

  try {
    await prisma.notificationPreference.upsert({
      where: { userId_eventType: { userId: user.id, eventType: known.type } },
      create: { userId: user.id, eventType: known.type, channels: parsed.data.channels },
      update: { channels: parsed.data.channels },
    });

    revalidatePath("/student/messages");
    return {
      ok: true,
      message:
        parsed.data.channels.length === 0
          ? `${known.label} is off. We will not tell you about it anywhere.`
          : `${known.label} saved.`,
    };
  } catch (caught) {
    if (isMissingSchema(caught)) {
      return {
        ok: false,
        error: "Email settings are not switched on yet on this environment, so this was not saved.",
      };
    }
    throw caught;
  }
}
